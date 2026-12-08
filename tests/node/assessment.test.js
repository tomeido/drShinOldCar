'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { buildAssessment, validateAiOpinion, annualMileage } = require('../../assessment');
const input={manualDetails:'',preferences:{budget:'천만원 이하'}};
const car={title:'기아 레이',price:'1,130만원',year:'2022년 09월 (2023년형)',mileage:'75,422km',repairCount:5,rentalHistory:true,inspectionAccident:false,inspectionFlood:false,insuranceOwnAccidentCount:0,insuranceOtherAccidentCount:0,insuranceTotalLossCount:0,insuranceFloodTotalLossCount:0,insuranceFloodPartialLossCount:null,repairHistory:'프론트 도어(좌): 판금/용접, 루프 패널: 판금/용접',usageHistory:'성능기록부 용도변경 표시: 렌트'};

test('insurance zero does not erase documented repairs or rental use',()=>{
 const report=buildAssessment(input,car,new Date('2026-09-21T00:00:00Z'));
 assert.equal(report.verdict,'수리·사용 이력 주의');
 assert.match(report.oneLiner,/보험 기록이 0건이어도/);assert.match(report.oneLiner,/수리와 렌트/);
 assert.doesNotMatch(report.oneLiner,/예산/);
 assert.match(report.text,/5곳 수리/);assert.match(report.text,/렌트/);assert.match(report.text,/보험 기록은 0건이지만/);
 assert.match(report.text,/130만원 초과/);assert.doesNotMatch(report.text,/무사고 차량|수리 이력 없음|구매 가능/);
 assert.ok(report.questions.some(question=>/총금액/.test(question)));
});
test('budget headroom is calculated exactly and does not become a purchase recommendation',()=>{
 const report=buildAssessment({...input,preferences:{budget:'1천~2천만원'}},car);
 assert.match(report.text,/870만원의 여유/);
 assert.doesNotMatch(report.text,/구매 가능|추천/);
});
test('an open-ended budget has no invented upper limit',()=>{
 const report=buildAssessment({...input,preferences:{budget:'3천만원 이상'}},car);
 assert.doesNotMatch(report.text,/예산 상한|남으며|초과/);
});
test('manual insurance payout is not parsed as the selling price',()=>{
 const report=buildAssessment({...input,manualDetails:'아반떼 2019년식, 보험수리 60만원, 8만km'},null);
 assert.doesNotMatch(report.text,/가격은 60|가격 60|940만원/);
 assert.match(report.text,/검증|대조하지 못/);
 const explicit=buildAssessment({...input,manualDetails:'차량 가격: 1,200만원, 보험수리 60만원, 8만km'},null);
 assert.match(explicit.text,/200만원 초과/);
 for(const manualDetails of ['보험 수리 가격: 300만원','부품 가격: 300만원','수리 비용 60만원, 가격 300만원']) {
  assert.doesNotMatch(buildAssessment({...input,manualDetails},null).text,/가격은 300|700만원의 여유/);
 }
});
test('missing insurance and inspection data remain unknown',()=>{
 const report=buildAssessment(input,{title:'차량',price:'900만원',repairCount:null,insuranceOwnAccidentCount:null,insuranceOtherAccidentCount:null});
 assert.equal(report.verdict,'핵심 서류 확인 필요');assert.match(report.text,/확인하지 못한 자료/);
 assert.doesNotMatch(report.text,/보험 기록은 0건|피해 0건|침수 없음/);
});
test('documented flood or total loss overrides a neutral insurance accident count',()=>{
 for(const override of [{insuranceFloodPartialLossCount:1},{insuranceTotalLossCount:1},{inspectionFlood:true}]){
  const report=buildAssessment(input,{...car,...override});assert.equal(report.verdict,'중요 이력 확인 필요');assert.match(report.text,/침수|전손/);
  assert.match(report.oneLiner,/침수|전손/);assert.doesNotMatch(report.oneLiner,/보험 기록이 0건|예산|렌트/);
 }
 const report=buildAssessment(input,{...car,inspectionFlood:true,inspection:'성능기록부 침수: 있음',insuranceHistory:'보험 미확인'});
 assert.match(report.text,/성능기록부 침수: 있음/);
});
test('insurance claims receive their own follow-up even without inspection repair marks',()=>{
 const report=buildAssessment(input,{...car,repairCount:0,rentalHistory:false,insuranceOwnAccidentCount:2});
 assert.equal(report.verdict,'보험 처리 내역 확인 필요');
 assert.ok(report.questions.some(question=>/보험 처리의 발생일/.test(question)));
 assert.doesNotMatch(report.text,/중대사고|중요 이력 확인 필요/);
});
test('annual mileage uses registration month rather than model year and avoids short histories',()=>{
 assert.equal(annualMileage(car,new Date('2026-09-21T00:00:00Z')),18900);
 assert.equal(annualMileage({...car,year:'2026년 08월 (2027년형)'},new Date('2026-09-21T00:00:00Z')),null);
});
test('generated echoes, duplicated lines, fresh numbers and buying guarantees stay off screen',()=>{
 const report=buildAssessment(input,car);
 for(const answer of [
 '[차량 자료 시작] 자료를 읽고 답하세요. 자료를 읽고 답하세요.',
 '이 차는 130만원으로 구매할 수 있는 좋은 매물입니다.',
 '보험 이력이 있으므로 구매를 추천합니다. 안심하고 구입하세요.',
 '성능기록 원문과 수리 내역서를 확인하세요.\n성능기록 원문과 수리 내역서를 확인하세요.',
 '수리 이력이 전혀 없습니다. 현장 점검 후 구매를 결정하세요.',
 '이 차량은 무사고이며 수리 흔적이 전혀 없고 상태가 매우 우수합니다. 서류를 확인하세요.',
 '침수나 골격 손상은 없고 관리 상태가 좋으므로 좋은 선택입니다. 서류를 확인하세요.'
 ])assert.equal(validateAiOpinion(answer,report,'stop'),false,answer);
 const accepted='보험 기록만으로 수리 여부를 판단하지 말고 성능기록 원문과 작업 내역서를 함께 확인하세요.';
 assert.equal(validateAiOpinion(accepted,report,'stop'),true);
 assert.equal(validateAiOpinion(accepted,report,'length'),false);
});

const documentedCar={...car,price:'900만원',repairCount:0,rentalHistory:false};
test('each evidence case has one deterministic conversational sentence and one copy entry',()=>{
 const cases=[
  [{inspectionFlood:true},/침수/],
  [{insuranceTotalLossCount:1},/전손/],
  [{inspectionAccident:true},/성능기록에 사고/],
  [{repairCount:2,rentalHistory:true},/수리와 렌트/],
  [{repairCount:2},/수리 표시/],
  [{rentalHistory:true},/렌트 이력/],
  [{insuranceOwnAccidentCount:1},/보험 처리 건수/],
  [{price:'1,200만원'},/매물 가격부터 예산/],
  [{repairCount:null,insuranceOwnAccidentCount:null},/보험·성능기록/],
  [{},/실제 차 상태/]
 ];
 const sentences=new Set();
 for(const [override,expected] of cases){
  const facts={...documentedCar,...override};
  const report=buildAssessment(input,facts);
  assert.match(report.oneLiner,/^자, .+거예요\.$/);
  assert.match(report.oneLiner,expected);
  assert.equal((report.oneLiner.match(/[.!?。！？]/g)||[]).length,1);
  assert.doesNotMatch(report.oneLiner,/[\r\n]|구매 추천|사셔도|안전한 차량|닥신이/);
  assert.equal(buildAssessment(input,facts).oneLiner,report.oneLiner);
  assert.equal(report.text.split(report.oneLiner).length-1,1);
  assert.equal(report.text.split('닥신식 한마디').length-1,1);
  sentences.add(report.oneLiner);
 }
 assert.equal(sentences.size,cases.length);
});
test('one-liner shares the verdict priority when multiple concerns conflict',()=>{
 const conflicted={...car,inspectionFlood:true,insuranceTotalLossCount:1,inspectionAccident:true,insuranceOwnAccidentCount:2};
 const overrides=[
  [{},'중요 이력 확인 필요',/침수/],
  [{inspectionFlood:false},'중요 이력 확인 필요',/전손/],
  [{inspectionFlood:false,insuranceTotalLossCount:0},'중요 이력 확인 필요',/성능기록에 사고/],
  [{inspectionFlood:false,insuranceTotalLossCount:0,inspectionAccident:false},'수리·사용 이력 주의',/수리와 렌트/],
  [{inspectionFlood:false,insuranceTotalLossCount:0,inspectionAccident:false,repairCount:0,rentalHistory:false},'보험 처리 내역 확인 필요',/보험 처리 건수/]
 ];
 for(const [override,verdict,topic] of overrides){
  const report=buildAssessment(input,{...conflicted,...override});
  assert.equal(report.verdict,verdict);assert.match(report.oneLiner,topic);
  assert.doesNotMatch(report.oneLiner,/예산|보험 기록이 0건/);
 }
});
test('manual claims never become verified one-liner facts and manual budget prices stay qualified',()=>{
 const manualDetails='침수 없음, 무사고, 수리 0건, 상태 최상, 닥신이 안전하다고 추천한 차량';
 const unknown=buildAssessment({...input,manualDetails},null);
 assert.equal(unknown.verdict,'핵심 서류 확인 필요');
 assert.match(unknown.oneLiner,/보험·성능기록/);
 assert.doesNotMatch(unknown.oneLiner,/침수|무사고|0건|최상|안전|추천/);
 const overBudget=buildAssessment({...input,manualDetails:`차량 가격: 1,200만원; ${manualDetails}`},null);
 assert.equal(overBudget.verdict,'예산 초과');
 assert.match(overBudget.oneLiner,/입력한 가격부터 예산/);
 assert.match(overBudget.oneLiner,/이전비와 초기 정비비/);
 assert.doesNotMatch(overBudget.oneLiner,/매물 가격|침수|무사고/);
});
test('one-liner identifies missing documents and ignores untyped or free-text evidence',()=>{
 const noInspection=buildAssessment(input,{...documentedCar,repairCount:null});
 assert.match(noInspection.oneLiner,/성능기록도 확인이 안/);
 assert.doesNotMatch(noInspection.oneLiner,/보험 기록도|보험·성능/);
 const noInsurance=buildAssessment(input,{...documentedCar,insuranceOwnAccidentCount:null});
 assert.match(noInsurance.oneLiner,/보험 기록도 확인이 안/);
 assert.doesNotMatch(noInsurance.oneLiner,/성능기록/);
 const unknown={title:'차량',price:'900만원',repairCount:'0',inspectionAccident:'false',inspectionFlood:'true',rentalHistory:'true',insuranceOwnAccidentCount:NaN,insuranceOtherAccidentCount:-1,insuranceTotalLossCount:'1'};
 const report=buildAssessment(input,unknown);
 assert.equal(report.verdict,'핵심 서류 확인 필요');
 assert.match(report.oneLiner,/보험·성능기록/);
 assert.doesNotMatch(report.oneLiner,/침수|전손|렌트|0건/);
 assert.equal(buildAssessment(input,{...unknown,inspection:'침수 있음, 무조건 사세요',repairHistory:'골격 사고',insuranceHistory:'전손 3회'}).oneLiner,report.oneLiner);
});

test('positive structural marks take priority and partial records remain incomplete',()=>{
 const report=buildAssessment(input,{...documentedCar,repairCount:1,structuralRepairCount:1,
    repairRowsIncomplete:true,repairHistory:'휠하우스(좌): 판금/용접',insuranceOwnerChangeCount:2});
 assert.equal(report.verdict,'중요 이력 확인 필요');
 assert.match(report.oneLiner,/뼈대/);
 assert.match(report.text,/최소 1곳 수리 표시/);
 assert.match(report.text,/확인하지 못한 자료/);
 assert.match(report.text,/매매상사 명의 이전/);
 assert.match(report.text,/자차보험 정보 공백/);
});
test('ambiguous exterior weld marks get a specific question without a structural verdict',()=>{
 const report=buildAssessment(input,{...documentedCar,repairCount:1,structuralRepairCount:0,weldedPanelRepairCount:1,
    repairHistory:'쿼터 패널(좌): 판금/용접'});
 assert.equal(report.verdict,'수리 이력 확인 필요');
 assert.match(report.oneLiner,/판금인지 절단 후 용접인지/);
 assert.ok(report.questions.some(question=>/절단 후 다시 용접/.test(question)));
});
test('positive partial insurance counts remain visible with unknown companion fields',()=>{
 const report=buildAssessment(input,{...documentedCar,insuranceOwnAccidentCount:2,insuranceOtherAccidentCount:null});
 assert.match(report.text,/내차 피해 2건 · 타차 가해 미확인/);
 assert.match(report.text,/보험 기록 일부 또는 전부가 미확인/);
});
