'use strict';

const { test, beforeEach, afterEach, mock } = require('node:test');
const assert = require('node:assert/strict');
let encar;

beforeEach(() => {
    delete require.cache[require.resolve('../../encar')];
    encar = require('../../encar');
});
afterEach(() => mock.restoreAll());

const url = id => `https://fem.encar.com/cars/detail/${id}`;
function vehicle(id = '42569106') {
    // The dummy/original relationship mirrors the public home-service API.
    return {
        vehicleId: 42566882,
        manage: { dummy: true, dummyVehicleId: Number(id) },
        category: {
            manufacturerName: '기아', modelName: '더 뉴 기아 레이', gradeName: '밴',
            gradeDetailName: '2인승 프레스티지 스페셜', yearMonth: '202209', formYear: '2023',
            originPrice: 9999
        },
        advertisement: { price: 1130, status: 'ADVERTISE', advertisementType: 'NORMAL', diagnosisCar: true },
        spec: { mileage: 75422, fuelName: '가솔린', colorName: '검정색', transmissionName: '오토', displacement: 998 },
        condition: { accident: { recordView: true }, inspection: { formats: ['TABLE'] } },
        // Neither an unrelated recommendation nor a seller's claim is evidence.
        recommendations: [{ price: 100 }],
        contents: { text: '무사고 확실! 1인소유! 500만원!' }
    };
}
function json(payload, init = {}) {
    return new Response(JSON.stringify(payload), { headers: { 'Content-Type': 'application/json' }, ...init });
}

test('normalizes Encar hosts and extracts complete IDs from desktop/mobile URLs', () => {
    assert.equal(encar.normalizeEncarUrl('  fem.encar.com/cars/detail/123  '), url('123'));
    assert.equal(encar.normalizeEncarUrl('//m.encar.com/ca/cardetail.do?CarId=123'), 'https://m.encar.com/ca/cardetail.do?CarId=123');
    for (const raw of [url('123'), `${url('123')}/?tracking=1`, 'HTTPS://FEM.ENCAR.COM/CARS/DETAIL/123',
        'www.encar.com/dc/dc_cardetailview.do?carid=123', 'https://m.encar.com/ca/cardetail.do?CarId=123']) {
        assert.equal(encar.extractCarId(raw), '123', raw);
    }
});

test('rejects lookalike hosts, credentials, ports, malformed IDs and ambiguous IDs', () => {
    for (const raw of [null, undefined, {}, 123, '', 'not a url',
        'https://evilencar.com/cars/detail/123', 'https://encar.com.evil.test/cars/detail/123',
        'https://encar.com@localhost/cars/detail/123', 'https://user@encar.com/cars/detail/123',
        'https://encar.com:9999/cars/detail/123', 'file://encar.com/cars/detail/123',
        'https://encar.com\\@localhost/cars/detail/123', 'https://encar.com/\ncars/detail/123']) {
        assert.equal(encar.normalizeEncarUrl(raw), null, String(raw));
        assert.equal(encar.extractCarId(raw), null, String(raw));
    }
    for (const raw of [url('123abc'), url('0'), url('0123'), url('123/extra'),
        'https://encar.com/?carid=123abc', 'https://encar.com/?carid=12.3', 'https://encar.com/?carid=123&CarId=456',
        `${url('123')}?carid=456`, `${url('bad')}?carid=123`, 'https://encar.com/#carid=123']) {
        assert.equal(encar.extractCarId(raw), null, raw);
    }
});

test('fetches only the fixed origin and retains verified facts while marking unknown history', async () => {
    const fetch = mock.method(globalThis, 'fetch', async (target, options) => {
        assert.ok([
            'https://api.encar.com/v1/readside/vehicle/42569106',
            'https://api.encar.com/v1/readside/inspection/vehicle/42566882',
            'https://api.encar.com/v1/readside/record/vehicle/42566882/summary',
            'https://api.encar.com/v1/readside/diagnosis/vehicle/42566882'
        ].includes(target));
        assert.equal(options.redirect, 'manual');
        assert.ok(options.signal instanceof AbortSignal);
        return target.endsWith('/vehicle/42569106') ? json(vehicle()) : new Response(null, { status: 404 });
    });
    const data = await encar.fetchEncarData('http://m.encar.com/ca/cardetail.do?carid=42569106&redirect=http://localhost');
    assert.equal(data.title, '기아 더 뉴 기아 레이 밴 2인승 프레스티지 스페셜');
    assert.equal(data.price, '1,130만원');
    assert.equal(data.year, '2022년 09월 (2023년형)');
    assert.equal(data.mileage, '75,422km');
    assert.equal(data.source, url('42569106'));
    assert.match(data.diagnosis, /세부 진단 결과 미조회/);
    assert.match(data.accidentHistory, /사고·보험금 내역 미조회/);
    assert.doesNotMatch(data.details, /무사고 확실|1인소유|500만원/);
    assert.equal(data.sourceVehicleId, '42566882');
    assert.equal(data.repairCount, null);
    assert.equal(data.insuranceOwnAccidentCount, null);
    assert.equal(fetch.mock.callCount(), 4);
});

test('missing price/mileage are unknown, not recommendations or fabricated zeroes', async () => {
    const payload = vehicle();
    payload.advertisement.price = null;
    payload.spec.mileage = null;
    payload.category.yearMonth = '202213';
    payload.category.formYear = null;
    mock.method(globalThis, 'fetch', async () => json(payload));
    const data = await encar.fetchEncarData(url('42569106'));
    assert.equal(data.price, '정보 없음');
    assert.equal(data.mileage, '정보 없음');
    assert.equal(data.year, '정보 없음');
});

test('does not present a lease or rental amount as the full purchase price', async () => {
    const payload = vehicle();
    payload.advertisement.leaseRentInfo = { monthlyPrice: 35 };
    mock.method(globalThis, 'fetch', async () => json(payload));
    assert.match((await encar.fetchEncarData(url('42569106'))).price, /계약 가격은 원문 확인/);
});

test('ten-minute cache avoids repeat fetches and cannot be modified by a caller', async () => {
    let now = Date.now();
    mock.method(Date, 'now', () => now);
    const fetch = mock.method(globalThis, 'fetch', async () => json(vehicle()));
    const first = await encar.fetchEncarData(url('42569106'));
    first.price = '조작됨';
    now += 10 * 60 * 1000 - 1;
    assert.equal((await encar.fetchEncarData(url('42569106'))).price, '1,130만원');
    assert.equal(fetch.mock.callCount(), 4);
    now += 1;
    await encar.fetchEncarData(url('42569106'));
    assert.equal(fetch.mock.callCount(), 8);
});

test('cache has at most 100 entries and evicts the least recently used vehicle', async () => {
    const fetch = mock.method(globalThis, 'fetch', async target => json(vehicle(target.split('/').pop())));
    for (let id = 100; id <= 199; id++) await encar.fetchEncarData(url(id));
    await encar.fetchEncarData(url(100)); // Keep this one; 101 is now oldest.
    await encar.fetchEncarData(url(200));
    await encar.fetchEncarData(url(100));
    assert.equal(fetch.mock.callCount(), 404);
    await encar.fetchEncarData(url(101));
    assert.equal(fetch.mock.callCount(), 408);
});

test('invalid input and pre-aborted requests make no network request', async () => {
    const fetch = mock.method(globalThis, 'fetch', async () => { throw new Error('must not fetch'); });
    await assert.rejects(encar.fetchEncarData('http://localhost/?carid=123'), { status: 400 });
    await assert.rejects(encar.fetchEncarData(url(123), { signal: AbortSignal.abort() }), { code: 'ABORT_ERR' });
    assert.equal(fetch.mock.callCount(), 0);
});

test('redirects, missing vehicles and mismatched IDs fail explicitly and are never cached', async () => {
    let count = 0;
    mock.method(globalThis, 'fetch', async () => {
        count++;
        if (count === 1) return new Response(null, { status: 302, headers: { Location: 'http://localhost' } });
        if (count === 2) return new Response(null, { status: 404 });
        return json(vehicle('999'));
    });
    await assert.rejects(encar.fetchEncarData(url('42569106')), /응답 302/);
    await assert.rejects(encar.fetchEncarData(url('42569106')), { status: 404 });
    await assert.rejects(encar.fetchEncarData(url('42569106')), /매물 번호가 일치하지/);
    assert.equal(count, 3);
});

test('rejects inactive ads, HTML and malformed JSON', async () => {
    const payload = vehicle();
    payload.advertisement.status = 'SOLD';
    const responses = [json(payload), new Response('<html>차단</html>', { headers: { 'Content-Type': 'text/html' } }),
        new Response('{broken', { headers: { 'Content-Type': 'application/json' } })];
    mock.method(globalThis, 'fetch', async () => responses.shift());
    await assert.rejects(encar.fetchEncarData(url('42569106')), { status: 404 });
    await assert.rejects(encar.fetchEncarData(url('42569106')), /JSON 대신 다른 응답/);
    await assert.rejects(encar.fetchEncarData(url('42569106')), /올바르지 않은 차량 JSON/);
});

test('limits response size using headers and actual streamed bytes', async () => {
    const responses = [
        new Response('{}', { headers: { 'Content-Type': 'application/json', 'Content-Length': String(1024 * 1024 + 1) } }),
        new Response('x'.repeat(1024 * 1024 + 1), { headers: { 'Content-Type': 'application/json' } })
    ];
    mock.method(globalThis, 'fetch', async () => responses.shift());
    await assert.rejects(encar.fetchEncarData(url('42569106')), /허용 크기를 초과/);
    await assert.rejects(encar.fetchEncarData(url('42569106')), /허용 크기를 초과/);
});

test('propagates cancellation during network access and reports timeout clearly', async () => {
    const controller = new AbortController();
    mock.method(globalThis, 'fetch', async (_target, { signal }) => {
        controller.abort();
        signal.throwIfAborted();
    });
    await assert.rejects(encar.fetchEncarData(url('42569106'), { signal: controller.signal }), { code: 'ABORT_ERR' });
    mock.restoreAll();
    mock.method(globalThis, 'fetch', async () => { throw new DOMException('timeout', 'TimeoutError'); });
    await assert.rejects(encar.fetchEncarData(url('42569106')), { status: 504, code: 'ETIMEDOUT' });
});

function inspection(overrides = {}) {
    return {
        vehicleId: 42566882,
        master: { accdient: false, simpleRepair: true, detail: {
            waterlog: false, issueDate: '20260807', usageChangeTypes: [{ code: '1', title: '렌트' }]
        } },
        outers: ['리어 도어(좌)', '프론트 도어(좌)', '사이드실 패널(좌)', '쿼터 패널(좌)', '루프 패널'].map(title => ({
            type: { title }, statusTypes: [{ code: 'W', title: '판금/용접' }]
        })),
        ...overrides
    };
}

function historyFetch({ inspect = inspection(), insurance = {}, diagnosis = {} } = {}) {
    return mock.method(globalThis, 'fetch', async target => {
        if (target.includes('/readside/vehicle/')) return json(vehicle());
        if (target.includes('/inspection/')) return json(inspect);
        if (target.includes('/record/')) return json(insurance);
        if (target.includes('/diagnosis/')) return json(diagnosis);
        throw new Error('unexpected target');
    });
}

test('keeps rental use and five panel repairs visible even when insurance and the accident box report zero', async () => {
    historyFetch({ insurance: {
        myAccidentCnt: 0, otherAccidentCnt: 0, totalLossCnt: 0, floodTotalLossCnt: 0,
        floodPartLossCnt: null, ownerChangeCnt: 0, loan: 1
    }, diagnosis: {
        vehicleId: 42566882, diagnosisDate: '2026-08-18T00:00:00', items: [
            { name: 'FRONT_DOOR_LEFT', resultCode: 'NORMAL' },
            { name: 'CHECKER_COMMENT', resultCode: null, result: '확실한 무사고 구매 추천!' }
        ]
    } });
    const data = await encar.fetchEncarData(url('42569106'));
    assert.equal(data.repairCount, 5);
    assert.equal(data.structuralRepairCount, 0);
    assert.equal(data.weldedPanelRepairCount, 3);
    assert.equal(data.rentalHistory, true);
    assert.equal(data.inspectionAccident, false);
    assert.equal(data.inspectionFlood, false);
    assert.equal(data.insuranceOwnAccidentCount, 0);
    assert.equal(data.insuranceOtherAccidentCount, 0);
    assert.equal(data.insuranceTotalLossCount, 0);
    assert.equal(data.insuranceFloodTotalLossCount, 0);
    assert.equal(data.insuranceFloodPartialLossCount, null);
    assert.equal(data.inspectionDate, '2026-08-07');
    assert.ok(data.historyCheckedAt);
    assert.match(data.repairHistory, /루프 패널: 판금\/용접/);
    assert.match(data.usageHistory, /렌트/);
    assert.match(data.accidentHistory, /침수 분손 미확인/);
    assert.match(data.details, /5부위/);
    assert.match(data.details, /보험처리 0건.*수리 이력 없음과 다릅니다/);
    assert.doesNotMatch(data.details, /확실한 무사고 구매 추천/);
    data.repairCount = 0;
    assert.equal((await encar.fetchEncarData(url('42569106'))).repairCount, 5);
});

test('does not fabricate zeroes from missing, malformed or mismatched history responses', async () => {
    historyFetch({
        inspect: inspection({ vehicleId: 123 }),
        insurance: { myAccidentCnt: null, otherAccidentCnt: '0', totalLossCnt: false, floodTotalLossCnt: -1, floodPartLossCnt: 1.5 },
        diagnosis: { vehicleId: 123, items: [{ name: 'HOOD', resultCode: 'NORMAL' }] }
    });
    const data = await encar.fetchEncarData(url('42569106'));
    for (const field of ['repairCount', 'rentalHistory', 'inspectionAccident', 'inspectionFlood',
        'insuranceOwnAccidentCount', 'insuranceOtherAccidentCount', 'insuranceTotalLossCount',
        'insuranceFloodTotalLossCount', 'insuranceFloodPartialLossCount']) assert.equal(data[field], null, field);
    assert.equal(data.historyCheckedAt, '');
    assert.match(data.inspection, /내용 미조회/);
    assert.match(data.diagnosis, /결과 미조회/);
});

test('empty usage-change lists remain unknown, while an explicit none label is retained', async () => {
    const payload = inspection();
    payload.master.detail.usageChangeTypes = [];
    payload.master.simpleRepair = false;
    payload.outers = [];
    historyFetch({ inspect: payload });
    const data = await encar.fetchEncarData(url('42569106'));
    assert.equal(data.rentalHistory, null);
    assert.equal(data.repairCount, 0);
    assert.match(data.usageHistory, /미확인/);
    delete require.cache[require.resolve('../../encar')];
    encar = require('../../encar');
    payload.master.detail.usageChangeTypes = [{ title: '없음' }];
    assert.equal((await encar.fetchEncarData(url('42569106'))).rentalHistory, false);
});

test('a positive repair survives a malformed neighboring row', async () => {
    const payload = inspection();
    payload.outers = [
        { type: { title: '휠 하우스(좌)' }, statusTypes: [{ code: 'W', title: '판금/용접' }] },
        { type: { title: '미확인' }, statusTypes: [] }
    ];
    historyFetch({ inspect: payload });
    const data = await encar.fetchEncarData(url('42569106'));
    assert.equal(data.repairCount, 1);
    assert.equal(data.structuralRepairCount, 1);
    assert.equal(data.weldedPanelRepairCount, null);
    assert.equal(data.repairRowsIncomplete, true);
    assert.match(data.repairHistory, /휠 하우스.*일부 부위 미확인/);
});

function publicPage(payload) {
    const state = JSON.stringify({cars:{base:payload}});
    return new Response(`<!doctype html><script>__PRELOADED_STATE__ = ${state};</script>`, {
        headers: { 'Content-Type': 'text/html' }
    });
}
test('API HTML 404 reads only the matching public ad and links to unverified records', async () => {
    const payload = { ...vehicle(), queryCarId: '42569106' };
    const request = mock.method(globalThis, 'fetch', async target => {
        if (target.startsWith('https://api.encar.com/')) {
            return new Response('<html>조회 제한</html>', { status: 404, headers: { 'Content-Type': 'text/html' } });
        }
        assert.equal(target, url('42569106'));
        return publicPage(payload);
    });
    const data = await encar.fetchEncarData(url('42569106'));
    assert.equal(request.mock.callCount(), 2);
    assert.equal(data.listingSource, '엔카 공개 상세 페이지');
    assert.equal(data.title, '기아 더 뉴 기아 레이 밴 2인승 프레스티지 스페셜');
    assert.equal(data.insuranceSource, 'https://fem.encar.com/cars/report/accident/42566882');
    assert.equal(data.inspectionSource, 'https://fem.encar.com/cars/report/inspect/42566882');
    assert.equal(data.insuranceOwnAccidentCount, null);
    assert.equal(data.repairCount, null);
});

test('public ad fallback rejects an unrelated page and a closed listing', async () => {
    const payload = { ...vehicle(), queryCarId: '999' };
    mock.method(globalThis, 'fetch', async target => target.startsWith('https://api.encar.com/')
        ? new Response('<html></html>', { status: 404, headers: { 'Content-Type': 'text/html' } })
        : publicPage(payload));
    await assert.rejects(encar.fetchEncarData(url('42569106')), /판매 상태를 확인하지 못했습니다/);
    payload.queryCarId = '42569106';
    payload.advertisement.status = 'SOLD';
    await assert.rejects(encar.fetchEncarData(url('42569106')), { status: 404 });
});

test('malformed repair rows and invalid inspection dates stay unknown', async () => {
    const payload = inspection();
    payload.outers = [{ type: { title: '루프 패널' }, statusTypes: [] }];
    payload.master.detail.issueDate = '20260230';
    historyFetch({ inspect: payload });
    const data = await encar.fetchEncarData(url('42569106'));
    assert.equal(data.repairCount, null);
    assert.equal(data.inspectionDate, '');
    assert.match(data.repairHistory, /미확인/);
});

test('optional history failures, blocking responses and redirects preserve the base listing', async () => {
    for (const response of [
        () => new Response(null, { status: 403 }),
        () => new Response(null, { status: 302, headers: { Location: 'http://localhost' } }),
        () => { throw new DOMException('timeout', 'TimeoutError'); }
    ]) {
        delete require.cache[require.resolve('../../encar')];
        encar = require('../../encar');
        mock.method(globalThis, 'fetch', async target => target.includes('/readside/vehicle/') ? json(vehicle()) : response());
        const data = await encar.fetchEncarData(url('42569106'));
        assert.equal(data.price, '1,130만원');
        assert.equal(data.repairCount, null);
        assert.equal(data.historyCheckedAt, '');
        mock.restoreAll();
    }
});

test('user cancellation during optional history still cancels the whole request', async () => {
    const controller = new AbortController();
    mock.method(globalThis, 'fetch', async target => {
        if (target.includes('/readside/vehicle/')) return json(vehicle());
        controller.abort();
        controller.signal.throwIfAborted();
    });
    await assert.rejects(encar.fetchEncarData(url('42569106'), { signal: controller.signal }), { code: 'ABORT_ERR' });
});

test('does not fetch history endpoints without corresponding public availability flags', async () => {
    const payload = vehicle();
    payload.condition = {};
    payload.advertisement.diagnosisCar = false;
    const fetch = mock.method(globalThis, 'fetch', async () => json(payload));
    const data = await encar.fetchEncarData(url('42569106'));
    assert.equal(fetch.mock.callCount(), 1);
    assert.equal(data.rentalHistory, null);
    assert.equal(data.insuranceOwnAccidentCount, null);
});
