'use strict';

const count = value => Number.isSafeInteger(value) && value >= 0 ? value : null;
const format = value => value.toLocaleString('ko-KR');
const money = value => `${format(value)}만원`;
const sentence = value => `${value.replace(/[.。\s]+$/, '')}.`;
function priceOf(car, manual) {
    const listed = car?.price?.match(/^([\d,]+(?:\.\d+)?)만원$/);
    if (listed) return { value: parseAmount(listed[1]), source: '엔카 매물' };
    // Free-text insurance payouts must never be mistaken for a selling price.
    if (!car) {
        const match = manual.match(/(?:차량\s*가격|매물\s*가격|판매가|매매가|(?:^|[\n;])\s*가격)\s*[:：]?\s*([\d,]+(?:\.\d+)?)\s*만\s*원(?!\s*대|\s*~|\s*～)/);
        if (match) return { value: parseAmount(match[1]), source: '직접 입력(검증 전)' };
    }
    return { value: null, source: '' };
}
function parseAmount(value) {
    if (!/^(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d+)?$/.test(value)) return null;
    const amount = Number(value.replaceAll(',', ''));
    return amount > 0 && amount <= Number.MAX_SAFE_INTEGER ? amount : null;
}
function budgetMaximum(value) {
    const choices = { '천만원 이하': 1000, '1천~2천만원': 2000, '2천~3천만원': 3000 };
    if (Object.hasOwn(choices, value)) return choices[value];
    const explicit = String(value || '').match(/^([\d,]+)\s*만\s*원(?:\s*이하)?$/);
    return explicit ? parseAmount(explicit[1]) : null;
}
function annualMileage(car, now) {
    const registered = car?.year?.match(/^(\d{4})년\s*(0[1-9]|1[0-2])월/);
    const mileage = car?.mileage?.match(/^([\d,]+)km$/);
    if (!registered || !mileage) return null;
    const months = (now.getUTCFullYear() - Number(registered[1])) * 12 + now.getUTCMonth() + 1 - Number(registered[2]);
    if (months < 12 || months > 600) return null;
    return Math.round(Number(mileage[1].replaceAll(',', '')) * 12 / months / 100) * 100;
}

function buildAssessment(input, car, now = new Date()) {
    const points = [];
    const questions = [];
    const add = (title, detail, kind = 'fact') => points.push({ title, detail, kind });
    const repairs = count(car?.repairCount);
    const structure = count(car?.structuralRepairCount);
    const weldedPanels = count(car?.weldedPanelRepairCount);
    const own = count(car?.insuranceOwnAccidentCount);
    const other = count(car?.insuranceOtherAccidentCount);
    const ownerChanges = count(car?.insuranceOwnerChangeCount);
    const flood = car?.inspectionFlood === true ||
        count(car?.insuranceFloodTotalLossCount) > 0 || count(car?.insuranceFloodPartialLossCount) > 0;
    const totalLoss = count(car?.insuranceTotalLossCount) > 0;
    const theft = count(car?.insuranceTheftCount) > 0;
    const rental = car?.rentalHistory === true;
    const commercial = car?.commercialHistory === true;
    const usage = rental || commercial;
    const accident = car?.inspectionAccident === true;
    const hasRepair = repairs > 0 || car?.inspectionSimpleRepair === true;
    const price = priceOf(car, input.manualDetails || '');
    const maximum = budgetMaximum(input.preferences?.budget);
    const gap = price.value !== null && maximum !== null ? price.value - maximum : null;
    const insuranceKnown = own !== null && other !== null;
    const inspectionKnown = typeof car?.inspectionAccident === 'boolean' && repairs !== null && !car?.repairRowsIncomplete;
    const missing = [!inspectionKnown && '성능기록', !insuranceKnown && '보험 기록'].filter(Boolean).join('·');
    let verdict = '실차 확인 후 판단';
    let summary = '공개 서류에서 확인한 내용과 실제 차량 상태를 대조한 뒤 결정하세요.';
    // Original rule-based commentary follows the verdict's evidence priority;
    // free-text descriptions and optional model output cannot change its claims.
    let oneLiner = '자, 서류로 먼저 걸러봤으니 실제 차 상태와 초기 정비비까지 확인할 차례인 거예요.';

    if (flood || totalLoss || structure > 0 || accident || theft) {
        const flags = [flood && '침수', totalLoss && '보험 전손', structure > 0 && '주요 골격 수리',
            accident && '성능기록상 사고', theft && '보험 도난'].filter(Boolean).join('·');
        verdict = '중요 이력 확인 필요';
        summary = `${flags} 표시가 있습니다. 매입 판단 전에 해당 기록과 수리 범위를 확인해야 합니다.`;
        oneLiner = flood
            ? '자, 침수 표시가 있으면 차값부터 볼 게 아니라 기록 원문과 수리 내역부터 확인하셔야 하는 거예요.'
            : totalLoss
                ? '자, 보험 전손 표시가 있는데 손상 범위와 수리 내역도 모르고 차값만 보고 판단하시면 안 되는 거예요.'
                : structure > 0
                    ? '자, 뼈대에 수리 표시가 있으면 방문을 잡기 전에 성능기록 원문과 작업 내역부터 맞춰보는 거예요.'
                    : accident
                        ? '자, 성능기록에 사고 표시가 있으면 어느 부위를 어떻게 수리했는지부터 확인하셔야 하는 거예요.'
                        : '자, 도난 이력이 보이면 회수 당시 상태와 그 뒤 정비 내역부터 확인하셔야 하는 거예요.';
        add('중요 이력', `${flags} 표시를 확인했습니다. ${[car.inspection, car.insuranceHistory].filter(Boolean).map(sentence).join(' ')}`.trim(), 'attention');
        questions.push(`${flags} 기록의 발생일, 손상 범위와 수리 내역서를 보여줄 수 있나요?`);
    } else if (hasRepair || usage) {
        const usageLabel = rental && commercial ? '렌트·영업용' : rental ? '렌트' : '영업용';
        verdict = hasRepair && usage ? '수리·사용 이력 주의' : hasRepair ? '수리 이력 확인 필요' : `${usageLabel} 이력 확인 필요`;
        const repairLabel = repairs > 0 ? `${car.repairRowsIncomplete ? '최소 ' : ''}${repairs}곳의 수리 표시` : '단순수리 표시';
        summary = '성능기록에서 ' + [hasRepair && repairLabel, usage && `${usageLabel} 이력`].filter(Boolean).join(' 및 ') + '을 확인했습니다. 작업 범위와 사용 기간을 확인하세요.';
        const insuranceCaveat = insuranceKnown && own === 0 && other === 0 ? '보험 기록이 0건이어도 ' : '';
        oneLiner = hasRepair && usage
            ? `자, ${insuranceCaveat}수리와 ${usageLabel} 이력이 같이 있으면 수리 내역과 사용 기간부터 확인하셔야 하는 거예요.`
            : weldedPanels > 0
                ? `자, ${insuranceCaveat}쿼터·루프·사이드실의 수리 표시를 보면 판금인지 절단 후 용접인지부터 물어보는 거예요.`
                : hasRepair
                    ? `자, ${insuranceCaveat}성능기록에 수리 표시가 있으면 어디를 왜 고쳤는지 확인하는 게 먼저인 거예요.`
                    : `자, ${usageLabel} 이력은 실제 사용 기간과 정기 정비 내역을 같이 보는 거예요.`;
    } else if (own > 0 || other > 0) {
        verdict = '보험 처리 내역 확인 필요';
        summary = '보험 사고 기록이 있습니다. 처리 건수만으로 손상 정도를 판단할 수 없으므로 부위와 수리 내용을 확인하세요.';
        oneLiner = '자, 보험 처리 건수만 보고 큰 사고다 아니다 할 게 아니라 어느 부위를 어떻게 고쳤는지 확인하셔야 하는 거예요.';
    } else if (gap > 0) {
        verdict = '예산 초과';
        summary = `${car ? '매물 가격' : '직접 입력한 가격'}이 선택한 예산 상한을 ${money(gap)} 초과합니다. 이전비와 초기 정비비는 별도입니다.`;
        oneLiner = `자, ${car ? '매물 가격' : '입력한 가격'}부터 예산을 넘는데 이전비와 초기 정비비까지 더해서 감당할 수 있는지 계산하셔야 하는 거예요.`;
    } else if (!inspectionKnown || !insuranceKnown) {
        verdict = '핵심 서류 확인 필요';
        const source = !inspectionKnown && !insuranceKnown ? '보험·성능기록' : missing;
        summary = `${source} 원문이 필요합니다. 서류를 대조한 뒤 실차를 볼지 정하세요.`;
        oneLiner = `자, ${source}도 확인이 안 됐으면 방문부터 잡기 전에 원문을 받아보는 거예요.`;
    }

    if (repairs > 0) {
        const note = weldedPanels > 0 ? ' 쿼터·루프·사이드실에 표시가 있으면 판금과 절단 후 용접을 구분해 확인하세요.' : '';
        add(`성능기록에 ${car.repairRowsIncomplete ? '최소 ' : ''}${repairs}곳 수리 표시`, `${sentence(car.repairHistory || '부위별 원문을 확인하세요')}${note}${car.inspectionAccident === false ? ' 성능기록의 사고 항목은 ‘없음’으로 표시되어 있지만 수리 표시와는 별개입니다.' : ''}`, 'attention');
        if (weldedPanels > 0) questions.push('쿼터·루프·사이드실 중 표시된 부위는 판금했나요, 절단 후 다시 용접했나요?');
        questions.push('표시된 수리 부위의 수리 전 사진과 작업 내역서를 받을 수 있나요?');
    } else if (hasRepair) {
        add('단순수리 표시', '성능기록에 단순수리 표시가 있습니다. 부위와 수리 방법은 원문에서 확인하세요.', 'attention');
        questions.push('기록부에 표시된 단순수리는 어느 부위에서 어떤 작업을 했나요?');
    }
    if (usage) {
        const label = rental && commercial ? '렌트·영업용' : rental ? '렌트' : '영업용';
        add(`${label} 용도 이력`, `${sentence(car.usageHistory || '성능기록에 용도 이력이 표시되어 있습니다')} 사용 기간과 정비 내역을 확인하세요.`, 'attention');
        questions.push(`${label}으로 사용한 기간과 정기 정비 내역을 확인할 수 있나요?`);
    }
    if (own > 0 || other > 0) questions.push('보험 처리의 발생일과 수리 부위를 알 수 있을까요? 수리일과 매물로 나온 시점도 확인할 수 있나요?');
    if (missing) {
        const detail = car?.listingSource === '엔카 공개 상세 페이지' ? '공개 상세 페이지에서 제원을 확인했습니다. 이력은 엔카 원문에서 직접 확인해 주세요.' : '원문 서류에서 사고·수리·용도 표기를 확인하세요.';
        add('확인하지 못한 자료', `${missing} 일부 또는 전부가 미확인입니다. ${detail}`, 'unknown');
        questions.push(`${missing} 원문을 제공해 줄 수 있나요?`);
    }
    if (price.value !== null) {
        if (gap > 0) add(`예산 상한보다 ${money(gap)} 높음`, `${price.source} 가격 ${money(price.value)} − 예산 상한 ${money(maximum)} = ${money(gap)} 초과. 이전비·보험료·초기 정비비를 더하면 필요한 금액은 늘어납니다.`, 'attention');
        else if (gap !== null) add('차값과 예산', `${price.source} 가격은 ${money(price.value)}입니다. 선택한 예산 상한 ${money(maximum)}에서 차값을 빼면 ${money(-gap)}의 여유가 있으며, 이전비·보험료·초기 정비비를 별도로 확인해야 합니다.`);
        else add('가격 판단', `${price.source} 가격은 ${money(price.value)}입니다. 같은 연식·트림·주행거리의 비교 매물 자료가 없어 시세보다 싼지는 판단하지 않았습니다.`);
    }
    if (own !== null || other !== null) {
        const format = value => value === null ? '미확인' : `${value}건`;
        add('보험 사고 기록', `내차 피해 ${format(own)} · 타차 가해 ${format(other)}.${own === 0 && other === 0 && repairs > 0 ? ' 보험 기록은 0건이지만 성능기록에는 수리 표시가 있어 두 자료를 함께 봐야 합니다.' : ' 보험에 접수되지 않은 수리까지 없다는 뜻은 아닙니다.'}`);
    }
    if (ownerChanges !== null) {
        add('보험 기록의 소유자 변경', `${ownerChanges}회로 표시됩니다. 이전 날짜와 매매상사 명의 이전 여부를 대조하면 실제 사용자가 몇 명이었는지 확인하는 데 도움이 됩니다.`);
    }
    if (car) add('자차보험 정보 공백', '보험 원문에서 자차 정보가 제공되지 않는 기간이 있는지 확인하세요. 그 기간의 수리 여부는 보험 요약으로 판단하기 어렵습니다.', 'unknown');
    const average = annualMileage(car, now);
    if (average !== null) add('주행거리 계산', `등록월 이후 연평균 약 ${format(average)}km입니다. 등록월과 현재 주행거리의 단순 평균이며 실제 운행 형태나 차량 상태를 뜻하지 않습니다.`);
    if (!car) {
        add('직접 입력한 내용 기준', '차량 정보는 사용자가 적은 내용이며 원문 서류와 대조하지 못했습니다. 보험 수리금액을 차량 가격으로 추정하지 않습니다.', 'unknown');
    }
    if (maximum !== null && price.value === null) add('예산 비교 보류', '일시불 차량 가격을 확인한 뒤 이전비·보험료·초기 정비비를 더해 예산과 비교하세요.', 'unknown');
    if (maximum !== null) questions.push('이전비와 매도비 등 계약 시 필요한 총금액을 견적서로 받을 수 있나요?');
    questions.push('현장 점검에서 누유·경고등·타이어·소모품 상태와 최근 정비 내역을 확인할 수 있나요?');
    const report = { verdict, summary, oneLiner, points, questions };
    report.text = [car?.title || '직접 입력한 차량', ...(car?.inspectionDate ? [`성능점검일: ${car.inspectionDate}`] : []), verdict, summary, `\n닥신식 한마디\n${oneLiner}`, ...points.map(item => `\n${item.title}\n${item.detail}`), '\n판매자에게 확인할 것', ...questions.map(item => `• ${item}`),
        ...[car?.source, car?.inspectionSource, car?.insuranceSource].filter(Boolean)].join('\n');
    return report;
}

function validateAiOpinion(text, report, finishReason) {
    const trimmed = text.trim();
    if ((finishReason && finishReason !== 'stop') || trimmed.length < 25 || trimmed.length > 320) return false;
    // These are quality gates, not a claim to verify every possible assertion.
    if (/\[차량 자료|\[구매자 희망|다음.*줄.*쓰|답하세요|시스템 프롬프트|<think>|```/i.test(trimmed)) return false;
    const lines = trimmed.split(/\n+/).map(line => line.trim()).filter(line => line.length > 12);
    if (new Set(lines).size < lines.length) return false;
    // Calculated values already appear in the report. The explanation does not
    // need to generate fresh numbers or repeat a price under a different label.
    if (/\d/.test(trimmed)) return false;
    if (/구매(?:를|해도)?\s*(?:권장|추천|가능)|사셔도|사도\s*(?:괜찮|됩)|안심하고|안전한\s*(?:차|매물)|신뢰도.{0,6}(?:낮|높)|품질.{0,6}(?:낮|높)|닥신(?:TV)?(?:입니다|의 답변)/i.test(trimmed)) return false;
    if (/무사고|(?:침수|골격|고장|손상).{0,16}(?:없|정상|양호)|(?:상태|관리).{0,12}(?:좋|우수|양호|훌륭)|좋은\s*(?:선택|매물)/.test(trimmed)) return false;
    if (/수리|렌트/.test(report.verdict) && /수리\s*(?:이력|흔적|기록)?\s*(?:이|은|가)?\s*(?:없|전혀)|렌트\s*(?:이력)?\s*(?:이|은|가)?\s*없/.test(trimmed)) return false;
    if (!/확인|문의|요청/.test(trimmed)) return false;
    return true;
}

module.exports = { buildAssessment, validateAiOpinion, budgetMaximum, annualMileage };
