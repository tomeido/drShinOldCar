'use strict';

// The public vehicle endpoint is small enough to use on a phone without Chromium.
// Never fetch the submitted URL: only its validated numeric vehicle ID is used.
const API_ORIGIN = 'https://api.encar.com';
const WEB_ORIGIN = 'https://fem.encar.com';
const CACHE_TTL_MS = 10 * 60 * 1000;
const CACHE_MAX_ENTRIES = 100;
const REQUEST_TIMEOUT_MS = 12000;
const HISTORY_TIMEOUT_MS = 3500;
const MAX_RESPONSE_BYTES = 1024 * 1024;
const MISSING = '정보 없음';
const cache = new Map();

function fail(message, status = 502, code = 'ENCAR_ERROR') {
    return Object.assign(new Error(message), { status, statusCode: status, code });
}

function normalizeEncarUrl(raw) {
    if (typeof raw !== 'string') return null;
    let value = raw.trim();
    if (!value || value.length > 2048 || /[\s\\\u0000-\u001f\u007f]/u.test(value)) return null;
    if (value.startsWith('//')) value = `https:${value}`;
    else if (!/^[a-z][a-z\d+.-]*:/i.test(value)) value = `https://${value}`;
    try {
        const url = new URL(value);
        if (!['http:', 'https:'].includes(url.protocol)) return null;
        if (url.username || url.password || url.port) return null;
        if (url.hostname !== 'encar.com' && !url.hostname.endsWith('.encar.com')) return null;
        return url.href;
    } catch {
        return null;
    }
}

function extractCarId(raw) {
    const normalized = normalizeEncarUrl(raw);
    if (!normalized) return null;
    const url = new URL(normalized);
    const pathMatch = url.pathname.match(/^\/cars\/detail\/([1-9]\d{0,11})\/?$/i);
    // A malformed detail path must not be rescued by an unrelated query value.
    if (/^\/cars\/detail(?:\/|$)/i.test(url.pathname) && !pathMatch) return null;
    const queryIds = [...url.searchParams]
        .filter(([name]) => name.toLowerCase() === 'carid')
        .map(([, value]) => value);
    if (queryIds.length > 1) return null;
    if (queryIds.length && !/^[1-9]\d{0,11}$/.test(queryIds[0])) return null;
    if (pathMatch && queryIds.length && pathMatch[1] !== queryIds[0]) return null;
    return pathMatch?.[1] || queryIds[0] || null;
}

function cleanText(value, maxLength = 160) {
    return typeof value === 'string'
        ? value.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, maxLength)
        : '';
}

function validNumber(value, { positive = false } = {}) {
    // Null, empty strings and booleans must not turn into fabricated zeroes.
    if (typeof value !== 'number' || !Number.isFinite(value)) return false;
    return positive ? value > 0 : value >= 0;
}

function countOrNull(value) {
    return Number.isSafeInteger(value) && value >= 0 ? value : null;
}

function boolOrNull(value) {
    return typeof value === 'boolean' ? value : null;
}

function recordDate(value) {
    const text = cleanText(value, 30);
    const match = text.match(/^(\d{4})-?(\d{2})-?(\d{2})(?:T|$)/);
    if (!match) return '';
    const date = `${match[1]}-${match[2]}-${match[3]}`;
    const parsed = new Date(`${date}T00:00:00Z`);
    return !Number.isNaN(parsed.getTime()) && parsed.toISOString().startsWith(date) ? date : '';
}

function formatYear(category) {
    const ym = cleanText(category.yearMonth);
    const formYear = cleanText(category.formYear);
    const registered = /^(19|20)\d{2}(0[1-9]|1[0-2])$/.test(ym)
        ? `${ym.slice(0, 4)}년 ${ym.slice(4)}월` : '';
    const modelYear = /^(19|20)\d{2}$/.test(formYear) ? `${formYear}년형` : '';
    if (registered && modelYear) return `${registered} (${modelYear})`;
    return registered || (modelYear ? `${modelYear} (등록월 미확인)` : MISSING);
}

function parseVehicle(payload, carId) {
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
        throw fail('엔카 차량 정보의 형식이 변경되었거나 올바르지 않습니다.');
    }
    // Home-service advertisements may refer to an original vehicle ID. Only
    // accept that mapping when the response explicitly identifies this ad ID.
    const sameVehicle = String(payload.vehicleId) === carId;
    const sameDuplicate = payload.manage?.dummy === true && String(payload.manage.dummyVehicleId) === carId;
    if (!sameVehicle && !sameDuplicate) {
        throw fail('요청한 차량과 엔카 응답의 매물 번호가 일치하지 않습니다.');
    }
    const category = payload.category || {};
    const spec = payload.spec || {};
    const advertisement = payload.advertisement || {};
    if (!cleanText(category.modelName)) {
        throw fail('엔카 응답에서 차량명을 확인할 수 없습니다.');
    }
    if (advertisement.status && advertisement.status !== 'ADVERTISE') {
        throw fail('현재 공개 판매 중인 매물이 아닙니다. 엔카에서 판매 상태를 확인해 주세요.', 404);
    }
    const title = [category.manufacturerName, category.modelName, category.gradeName, category.gradeDetailName]
        .map(value => cleanText(value)).filter(Boolean).join(' ');
    const specialPrice = Boolean(advertisement.leaseRentInfo) ||
        (advertisement.advertisementType && advertisement.advertisementType !== 'NORMAL');
    const price = specialPrice
        ? '확인 필요 (리스·렌트 등 계약 가격은 원문 확인)'
        : validNumber(advertisement.price, { positive: true })
            ? `${advertisement.price.toLocaleString('ko-KR')}만원` : MISSING;
    const diagnosis = advertisement.diagnosisCar === true
        ? '엔카진단 등록 확인 (세부 진단 결과 미조회)'
        : advertisement.diagnosisCar === false ? '엔카진단 등록 표시 없음' : '엔카진단 등록 여부 미확인';
    const inspection = Array.isArray(payload.condition?.inspection?.formats) && payload.condition.inspection.formats.length
        ? '성능기록부 제공 표시 있음 (기록부 내용 미조회)'
        : '성능기록부 제공 여부 미확인';
    const recordAvailable = payload.condition?.accident?.recordView === true;
    const accidentHistory = recordAvailable
        ? '보험이력 조회 제공 표시 있음 (사고·보험금 내역 미조회)'
        : '사고·보험이력 미확인';
    const data = {
        carId,
        sourceVehicleId: /^[1-9]\d{0,11}$/.test(String(payload.vehicleId)) ? String(payload.vehicleId) : carId,
        title,
        price,
        year: formatYear(category),
        mileage: validNumber(spec.mileage) ? `${spec.mileage.toLocaleString('ko-KR')}km` : MISSING,
        fuel: cleanText(spec.fuelName) || MISSING,
        color: cleanText(spec.colorName) || MISSING,
        transmission: cleanText(spec.transmissionName) || MISSING,
        displacement: validNumber(spec.displacement) ? `${spec.displacement.toLocaleString('ko-KR')}cc` : MISSING,
        diagnosis,
        inspection,
        accidentHistory,
        insuranceHistory: '보험 상세 이력 미확인',
        repairHistory: '성능기록부 수리 부위 미확인',
        usageHistory: '렌트·용도변경 이력 미확인',
        inspectionDate: '',
        historyCheckedAt: '',
        repairCount: null,
        repairRowsIncomplete: false,
        structuralRepairCount: null,
        weldedPanelRepairCount: null,
        inspectionSimpleRepair: null,
        rentalHistory: null,
        commercialHistory: null,
        inspectionAccident: null,
        inspectionFlood: null,
        insuranceOwnAccidentCount: null,
        insuranceOtherAccidentCount: null,
        insuranceTotalLossCount: null,
        insuranceFloodTotalLossCount: null,
        insuranceFloodPartialLossCount: null,
        insuranceTheftCount: null,
        insuranceOwnerChangeCount: null,
        source: `${WEB_ORIGIN}/cars/detail/${carId}`,
        sourceApi: `${API_ORIGIN}/v1/readside/vehicle/${carId}`,
        fetchedAt: new Date().toISOString()
    };
    if (Array.isArray(payload.condition?.inspection?.formats) && payload.condition.inspection.formats.length) {
        data.inspectionSource = `${WEB_ORIGIN}/cars/report/inspect/${data.sourceVehicleId}`;
    }
    if (recordAvailable) data.insuranceSource = `${WEB_ORIGIN}/cars/report/accident/${data.sourceVehicleId}`;
    updateDetails(data);
    return data;
}

function updateDetails(data) {
    data.details = [
        `연식: ${data.year}, 주행거리: ${data.mileage}, 연료: ${data.fuel}, 색상: ${data.color}`,
        `변속기: ${data.transmission}, 배기량: ${data.displacement}`,
        data.diagnosis, data.inspection, data.accidentHistory,
        data.repairHistory, data.usageHistory,
        data.inspectionDate ? `성능점검 발급일: ${data.inspectionDate}` : '성능점검 발급일 미확인',
        '기록은 작성 당시의 정보이며 현재 상태를 보증하지 않습니다. 보험처리 0건·엔카진단 등록·성능기록부 사고 없음은 수리 이력 없음과 다릅니다. 골격·누유·소모품의 현재 상태는 실차 확인이 필요합니다.'
    ].join('\n');
}

function applyInspection(data, payload) {
    if (!payload || String(payload.vehicleId) !== data.sourceVehicleId ||
        !payload.master || typeof payload.master !== 'object') return false;
    const master = payload.master;
    const detail = master.detail || {};
    data.inspectionAccident = boolOrNull(master.accdient); // This spelling is used by Encar's public API.
    data.inspectionFlood = boolOrNull(detail.waterlog);
    data.inspectionSimpleRepair = boolOrNull(master.simpleRepair);
    data.inspectionDate = recordDate(detail.issueDate);
    const declared = (value, yes, no) => value === true ? yes : value === false ? no : '미확인';
    data.inspection = `성능기록부 조회: 사고 ${declared(data.inspectionAccident, '있음', '없음')} / 단순수리 ${declared(data.inspectionSimpleRepair, '있음', '없음')} / 침수 ${declared(data.inspectionFlood, '있음', '없음')} (기록부 표기 기준)`;
    if (Array.isArray(payload.outers)) {
        const repairs = payload.outers.map(item => {
            const part = cleanText(item?.type?.title, 70);
            const statuses = Array.isArray(item?.statusTypes)
                ? item.statusTypes.map(status => cleanText(status?.title, 40)).filter(Boolean) : [];
            return part && statuses.length ? `${part}: ${statuses.join('·')}` : '';
        });
        const repaired = payload.outers.filter(item => Array.isArray(item?.statusTypes) &&
            item.statusTypes.some(status => ['W', 'X'].includes(status?.code) ||
                /교환|판금|용접|수리/.test(cleanText(status?.title))));
        const parts = repaired.map(item => cleanText(item?.type?.title).replace(/\s/g, ''));
        // The inspection form treats these outer panels separately. Their
        // combined "판금/용접" code does not tell us whether they were cut.
        const structural = parts.filter(part => /사이드멤버|크로스멤버|휠하우스|인사이드패널|필러패널|대[시쉬]패널|플로어패널|트렁크플로어/.test(part)).length;
        const weldedPanels = parts.filter(part => /쿼터패널|루[프푸]패널|사이드[실씰]패널/.test(part)).length;
        data.repairRowsIncomplete = repairs.some(row => !row);
        if (structural || !data.repairRowsIncomplete) data.structuralRepairCount = structural;
        if (weldedPanels || !data.repairRowsIncomplete) data.weldedPanelRepairCount = weldedPanels;
        // Retain positive findings even if another row could not be read.
        if (repaired.length || !data.repairRowsIncomplete) data.repairCount = repaired.length || (data.inspectionSimpleRepair ? null : 0);
        if (!data.repairRowsIncomplete) {
            data.repairHistory = repairs.length
                ? `성능기록부 수리·상태 표시 ${repairs.length}부위: ${repairs.slice(0,40).join(', ')}`
                : data.inspectionSimpleRepair
                    ? '단순수리 항목은 있음으로 표시되며 부위는 미확인'
                    : '성능기록부에 외판·주요부위 수리·상태 표시 없음 (수리 이력 전체를 보증하지 않음)';
        } else if (repairs.some(Boolean)) {
            data.repairHistory = `성능기록부에서 읽힌 부위: ${repairs.filter(Boolean).slice(0,40).join(', ')} (일부 부위 미확인)`;
        }
    }
    if (Array.isArray(detail.usageChangeTypes)) {
        const usage = detail.usageChangeTypes.map(item => cleanText(item?.title, 60)).filter(Boolean);
        // Only explicit labels establish rental history; an empty list is not proof of its absence.
        if (usage.some(value => /렌트|대여/.test(value))) data.rentalHistory = true;
        if (usage.some(value => /택시|영업용\s*\(일반\)/.test(value))) data.commercialHistory = true;
        if (usage.length === 1 && /^(없음|해당\s*없음)$/.test(usage[0]) && detail.usageChangeTypes.length === 1) {
            data.rentalHistory = false;
            data.commercialHistory = false;
        }
        data.usageHistory = usage.length
            ? `성능기록부 용도변경 표시: ${usage.join('·')}`
            : '성능기록부 용도변경 항목 비어 있음 (렌트 이력 미확인)';
    }
    return true;
}

function applyInsurance(data, payload) {
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return false;
    if (payload.vehicleId != null && String(payload.vehicleId) !== data.sourceVehicleId) return false;
    const own = countOrNull(payload.myAccidentCnt);
    const other = countOrNull(payload.otherAccidentCnt);
    const loss = countOrNull(payload.totalLossCnt);
    const floodLoss = countOrNull(payload.floodTotalLossCnt);
    const floodPartial = countOrNull(payload.floodPartLossCnt);
    const owner = countOrNull(payload.ownerChangeCnt);
    const theft = countOrNull(payload.theftCnt);
    if ([own, other, loss, floodLoss, floodPartial, owner, theft].every(value => value === null)) return false;
    data.insuranceOwnAccidentCount = own;
    data.insuranceOtherAccidentCount = other;
    data.insuranceTotalLossCount = loss;
    data.insuranceFloodTotalLossCount = floodLoss;
    data.insuranceFloodPartialLossCount = floodPartial;
    data.insuranceOwnerChangeCount = owner;
    data.insuranceTheftCount = theft;
    const format = value => value === null ? '미확인' : `${value}건`;
    data.insuranceHistory = `보험이력 조회: 내차 피해 ${format(own)}, 타차 가해 ${format(other)}, 전손 ${format(loss)}, 침수 전손 ${format(floodLoss)}, 침수 분손 ${format(floodPartial)}, 도난 ${format(theft)}, 소유자 변경 ${owner === null ? '미확인' : `${owner}회`} (보험 미처리 수리는 포함되지 않을 수 있음)`;
    data.accidentHistory = data.insuranceHistory;
    return true;
}

function applyDiagnosis(data, payload) {
    if (!payload || String(payload.vehicleId) !== data.sourceVehicleId || !Array.isArray(payload.items)) return false;
    const items = payload.items.filter(item => item && item.resultCode && item.name && !item.name.endsWith('_COMMENT'));
    if (!items.length) return false;
    const normal = items.filter(item => item.resultCode === 'NORMAL').length;
    const date = recordDate(payload.diagnosisDate);
    data.diagnosis = `엔카진단 ${date || '(날짜 미확인)'}: 결과 코드가 있는 ${items.length}항목 중 정상 ${normal}항목, 정상 외 ${items.length - normal}항목 (외판 판금·도색 및 모든 상태를 보증하지 않음)`;
    return true;
}

async function enrichHistory(data, vehicle, requestSignal) {
    const signal = AbortSignal.any([requestSignal, AbortSignal.timeout(HISTORY_TIMEOUT_MS)]);
    const id = data.sourceVehicleId;
    const requests = [];
    if (Array.isArray(vehicle.condition?.inspection?.formats) && vehicle.condition.inspection.formats.includes('TABLE')) {
        requests.push([`inspection/vehicle/${id}`, applyInspection]);
    }
    if (vehicle.condition?.accident?.recordView === true) {
        requests.push([`record/vehicle/${id}/summary`, applyInsurance]);
    }
    if (vehicle.advertisement?.diagnosisCar === true) {
        requests.push([`diagnosis/vehicle/${id}`, applyDiagnosis]);
    }
    const results = await Promise.all(requests.map(async ([path, apply]) => {
        try {
            const response = await fetch(`${API_ORIGIN}/v1/readside/${path}`, {
                signal, redirect: 'manual', headers: { Accept: 'application/json' }
            });
            if (!response.ok) {
                await response.body?.cancel();
                return false;
            }
            return apply(data, await readLimitedJson(response));
        } catch {
            // Optional history must never make an otherwise valid listing fail.
            return false;
        }
    }));
    if (results.some(Boolean)) data.historyCheckedAt = new Date().toISOString();
    updateDetails(data);
}

async function readLimitedText(response, mime, typeError) {
    if (Number(response.headers.get('content-length')) > MAX_RESPONSE_BYTES) {
        await response.body?.cancel();
        throw fail('엔카 응답이 허용 크기를 초과했습니다.');
    }
    if (!mime.test(response.headers.get('content-type') || '')) {
        await response.body?.cancel();
        throw fail(typeError);
    }
    if (!response.body) throw fail('엔카에서 빈 응답을 받았습니다.');
    const reader = response.body.getReader();
    const chunks = [];
    let size = 0;
    try {
        while (true) {
            const { value, done } = await reader.read();
            if (done) break;
            size += value.byteLength;
            if (size > MAX_RESPONSE_BYTES) {
                await reader.cancel();
                throw fail('엔카 응답이 허용 크기를 초과했습니다.');
            }
            chunks.push(Buffer.from(value));
        }
    } finally {
        reader.releaseLock();
    }
    return Buffer.concat(chunks).toString('utf8');
}

const JSON_MIME = /^application\/(?:[\w.+-]*\+)?json\b/i;
const HTML_MIME = /^text\/html\b/i;

async function readLimitedJson(response) {
    const text = await readLimitedText(response, JSON_MIME, '엔카에서 차량 JSON 대신 다른 응답을 받았습니다. 잠시 후 다시 시도해 주세요.');
    try {
        return JSON.parse(text);
    } catch {
        throw fail('엔카에서 올바르지 않은 차량 JSON을 받았습니다.');
    }
}

async function fetchPublicListing(carId, signal) {
    const response = await fetch(`${WEB_ORIGIN}/cars/detail/${carId}`, {
        signal, redirect: 'manual', headers: { Accept: 'text/html' }
    });
    if (!response.ok) {
        await response.body?.cancel();
        if (response.status === 404 || response.status === 410) {
            throw fail('엔카 공개 페이지에서 매물을 찾지 못했습니다. 링크와 판매 상태를 확인해 주세요.', 404);
        }
        throw fail('엔카 공개 상세 페이지를 읽지 못했습니다. 차량 정보를 직접 입력해 주세요.');
    }
    const text = await readLimitedText(response, HTML_MIME, '엔카 공개 페이지의 응답 형식을 확인할 수 없습니다.');
    const state = text.match(/<script>\s*__PRELOADED_STATE__\s*=\s*([\s\S]*?)<\/script>/);
    let vehicle;
    try { vehicle = state && JSON.parse(state[1].trim().replace(/;$/, '')).cars?.base; }
    catch { /* Only parse JSON embedded in the public document. */ }
    if (!vehicle?.advertisement?.status || String(vehicle.queryCarId) !== carId) {
        throw fail('엔카 공개 페이지에서 이 매물의 판매 상태를 확인하지 못했습니다. 링크를 확인하거나 직접 입력해 주세요.');
    }
    const data = parseVehicle(vehicle, carId);
    data.listingSource = '엔카 공개 상세 페이지';
    data.sourceApi = null;
    return data;
}

async function fetchEncarData(raw, { signal } = {}) {
    const carId = extractCarId(raw);
    if (!carId) throw fail('차량 번호가 포함된 올바른 엔카 상세 페이지 링크를 입력해 주세요.', 400, 'INVALID_ENCAR_URL');
    if (signal?.aborted) throw fail('차량 정보 조회를 취소했습니다.', 499, 'ABORT_ERR');
    const now = Date.now();
    // Expire lazily: no background timers or unbounded cache on the phone.
    for (const [key, entry] of cache) if (entry.expiresAt <= now) cache.delete(key);
    const cached = cache.get(carId);
    if (cached) {
        cache.delete(carId);
        cache.set(carId, cached);
        return { ...cached.data };
    }
    const timeout = AbortSignal.timeout(REQUEST_TIMEOUT_MS);
    const requestSignal = signal ? AbortSignal.any([signal, timeout]) : timeout;
    try {
        const response = await fetch(`${API_ORIGIN}/v1/readside/vehicle/${carId}`, {
            signal: requestSignal,
            redirect: 'manual',
            headers: { Accept: 'application/json' }
        });
        let data;
        if (response.status === 404 && HTML_MIME.test(response.headers.get('content-type') || '')) {
            // Encar can send an HTML restriction page with a 404 on its JSON
            // endpoint. Read only the data already included on the public ad.
            await response.body?.cancel();
            data = await fetchPublicListing(carId, requestSignal);
        } else if (!response.ok) {
            await response.body?.cancel();
            if (response.status === 404 || response.status === 410) {
                throw fail('매물을 찾을 수 없습니다. 판매 종료 여부와 엔카 링크를 확인해 주세요.', 404);
            }
            if (response.status === 403 || response.status === 429) {
                throw fail('엔카에서 조회를 일시 제한했습니다. 잠시 후 다시 시도해 주세요.');
            }
            throw fail(`엔카 차량 조회에 실패했습니다 (응답 ${response.status}). 잠시 후 다시 시도해 주세요.`);
        } else {
            const vehicle = await readLimitedJson(response);
            data = parseVehicle(vehicle, carId);
            data.listingSource = '엔카 매물 API';
            await enrichHistory(data, vehicle, requestSignal);
        }
        if (signal?.aborted) throw fail('차량 정보 조회를 취소했습니다.', 499, 'ABORT_ERR');
        if (cache.size >= CACHE_MAX_ENTRIES) cache.delete(cache.keys().next().value);
        cache.set(carId, { data: Object.freeze(data), expiresAt: Date.now() + CACHE_TTL_MS });
        return { ...data };
    } catch (error) {
        if (signal?.aborted) throw fail('차량 정보 조회를 취소했습니다.', 499, 'ABORT_ERR');
        if (timeout.aborted || error.name === 'TimeoutError') {
            throw fail('엔카 응답 시간이 초과되었습니다. 인터넷 연결을 확인하고 다시 시도해 주세요.', 504, 'ETIMEDOUT');
        }
        if (error.code === 'ENCAR_ERROR') throw error;
        throw fail('엔카에 연결할 수 없습니다. 인터넷 연결을 확인하고 다시 시도해 주세요.');
    }
}

module.exports = { normalizeEncarUrl, extractCarId, fetchEncarData };
