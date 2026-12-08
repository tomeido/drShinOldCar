/*
 * Optional UI smoke check. Run against an already running application:
 *   BASE_URL=http://127.0.0.1:3010 node tests/node/browser-smoke.cjs
 *
 * API responses are mocked only inside this test. No listing or LLM request is
 * sent to the real backend. Reuses an existing Playwright installation without
 * adding a production dependency. Override PLAYWRIGHT_CORE_PATH/CHROMIUM_PATH
 * when running on another machine.
 */
'use strict';

require('../../scripts/browser-resource-guard.cjs')(__filename);

const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');

if (process.platform === 'android') {
  Object.defineProperty(process, 'platform', { value: 'linux' });
}
const playwrightPath = process.env.PLAYWRIGHT_CORE_PATH ||
  path.join(os.homedir(), 'armageddon/node_modules/playwright-core');
const { chromium } = require(playwrightPath);
const baseUrl = process.env.BASE_URL || 'http://127.0.0.1:3010';
const artifacts = path.resolve(__dirname, '../../artifacts/browser');

function sse(event, data) {
  return `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
}

async function main() {
  await fs.mkdir(artifacts, { recursive: true });
  const browser = await chromium.launch({
    executablePath: process.env.CHROMIUM_PATH ||
      '/data/data/com.termux/files/usr/bin/chromium-browser',
    headless: true,
    args: ['--no-sandbox', '--disable-dev-shm-usage'],
  });
  const context = await browser.newContext({
    viewport: { width: 390, height: 844 },
    isMobile: true,
    hasTouch: true,
    reducedMotion: 'reduce',
  });
  const page = await context.newPage();
  page.setDefaultTimeout(10_000);
  const pageErrors = [];
  const unexpectedApiRequests = [];
  const overflows = [];
  const checks = [];
  const submittedBodies = [];
  const selectors = {
    manual: '#manual-details',
    submit: '#generate-btn',
    cancel: '#stop-btn',
    error: '#error-message',
    result: '#analysis-output',
  };
  let scenario = 'success';
  let online = true;
  let releasePending;
  let intercepted = 0;
  page.on('pageerror', error => pageErrors.push(error.message));

  await page.route('**/api/**', async route => {
    const pathname = new URL(route.request().url()).pathname;
    if (pathname === '/api/status') {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          ok: true, llm: { ready: online, model: 's10e-local',
            ...(!online && { error: '테스트: 모델 연결이 끊어졌습니다.' }) }, busy: false,
        }),
      });
      return;
    }
    if (pathname !== '/api/analyze') {
      unexpectedApiRequests.push(pathname);
      await route.abort();
      return;
    }
    intercepted += 1;
    const submitted = route.request().postDataJSON();
    submittedBodies.push(submitted);
    if (scenario === 'cancel') {
      await new Promise(resolve => { releasePending = resolve; });
      await route.abort('aborted').catch(() => {});
      return;
    }
    if (scenario === 'http-error') {
      await route.fulfill({
        status: 503,
        contentType: 'application/json',
        body: JSON.stringify({ error: '테스트: 로컬 모델에 연결할 수 없습니다.' }),
      });
      return;
    }
    if (scenario === 'stream-error') {
      await route.fulfill({
        status: 200,
        contentType: 'text/event-stream',
        body: sse('status', { message: '테스트: 분석 준비 중' }) +
          sse('error', { error: '테스트: 분석 중 연결이 끊어졌습니다.' }),
      });
      return;
    }
    const answer = '테스트 응답: 보험 이력과 성능점검기록부를 확인하세요.\n' +
      '<img src=x onerror="window.__smokeXss=1">';
    await route.fulfill({
      status: 200,
      contentType: 'text/event-stream',
      body: sse('status', { message: '테스트: 로컬 분석 중' }) +
        sse('car', {
          data: submitted.url ? {
            title: '테스트 아반떼', price: '900만원', year: '2016',
            mileage: '100,000km', fuel: '가솔린', source: 'test fixture',
          } : null,
          warning: '테스트용 데이터입니다.',
          checklist: ['테스트: 보험 이력 원문을 확인하세요.', '테스트: 성능점검기록부를 확인하세요.'],
        }) +
        sse('token', { text: answer.slice(0, 17) }) +
        sse('token', { text: answer.slice(17) }) +
        sse('done', { model: 's10e-local', elapsedMs: 1500, truncated: false }),
    });
  });

  async function overflow(label) {
    const dimensions = await page.evaluate(() => ({
      viewport: innerWidth, document: document.documentElement.scrollWidth,
    }));
    if (dimensions.document > dimensions.viewport + 1) overflows.push({ label, ...dimensions });
  }

  async function screenshot(name) {
    await overflow(name);
    await page.screenshot({ path: path.join(artifacts, `${name}.png`), fullPage: true });
  }

  async function fillManual() {
    await page.locator(selectors.manual).fill(
      '테스트 입력: 현대 아반떼 2016년식, 10만 km, 900만원. 보험 이력과 성능점검기록부는 미확인.',
    );
  }

  async function waitIdle() {
    await page.waitForFunction(selector => !document.querySelector(selector).disabled, selectors.submit);
  }

  const assessment = {
    verdict: '테스트: 추가 확인 후 판단',
    summary: '차량 가격은 예산 안입니다. 보험·성능기록을 확인해야 합니다.',
    oneLiner: '자, 서류를 못 봤으면 좋다 나쁘다부터 정할 게 아니라 원문부터 확인하셔야 하는 거예요.',
    points: [
      { title: '예산 여유', detail: '차량 가격 900만원, 예산 상한까지 100만원입니다.', kind: 'fact' },
      { title: '보험 이력', detail: '원문 확인이 필요합니다.', kind: 'unknown' },
      { title: '성능기록', detail: '<img src=x onerror="window.__smokeXss=1">', kind: 'attention' },
    ],
    questions: ['보험 이력 원문을 보여 주세요.', '주요 골격 손상이 있나요?', '추가 비용은 얼마인가요?'],
    text: '매물 분석 · 확인된 정보 기준\n닥신식 한마디\n자, 서류를 못 봤으면 좋다 나쁘다부터 정할 게 아니라 원문부터 확인하셔야 하는 거예요.\n테스트: 추가 확인 후 판단\n차량 가격 900만원\n보험 이력 원문을 보여 주세요.',
  };

  // Feed the first SSE events immediately and keep the response open until the
  // test releases the tail. This checks the UI before model output is available.
  async function stageAssessment(tail, report = assessment) {
    const prefix = sse('car', {
      data: { title: '테스트 아반떼', price: '900만원' },
      checklist: ['중복되면 안 되는 기존 확인 항목'],
    }) + sse('assessment', report);
    await page.evaluate(({ prefix, tail }) => {
      const originalFetch = window.fetch;
      window.fetch = function (resource, options) {
        if (new URL(String(resource), location.href).pathname !== '/api/analyze') {
          return originalFetch.call(this, resource, options);
        }
        window.fetch = originalFetch;
        const encoder = new TextEncoder();
        return Promise.resolve(new Response(new ReadableStream({
          start(controller) {
            controller.enqueue(encoder.encode(prefix));
            const abort = () => {
              delete window.__finishAssessment;
              controller.error(new DOMException('The operation was aborted.', 'AbortError'));
            };
            options?.signal?.addEventListener('abort', abort, { once: true });
            window.__finishAssessment = () => {
              options?.signal?.removeEventListener('abort', abort);
              controller.enqueue(encoder.encode(tail));
              controller.close();
              delete window.__finishAssessment;
            };
          },
        }), { headers: { 'Content-Type': 'text/event-stream' } }));
      };
    }, { prefix, tail });
  }

  try {
    await page.goto(baseUrl, { waitUntil: 'networkidle' });
    await screenshot('mobile-home');
    await page.locator(selectors.submit).click();
    await page.locator(selectors.error).waitFor({ state: 'visible' });
    assert.equal(intercepted, 0);
    await page.locator(selectors.manual).fill('아반떼');
    await page.locator(selectors.submit).click();
    await page.waitForFunction(selector => document.querySelector(selector)?.textContent.includes('10자'), selectors.error);
    assert.equal(intercepted, 0);
    checks.push('empty and too-short manual input are validated before any API request');
    await fillManual();
    await page.locator(selectors.submit).click();
    await page.waitForFunction(selector => document.querySelector(selector)?.textContent.includes('테스트 응답'), selectors.result);
    await waitIdle();
    assert.equal(submittedBodies[0].url || '', '');
    assert.match(submittedBodies[0].manualDetails, /테스트 입력/);
    assert.equal(await page.evaluate(() => window.__smokeXss || 0), 0);
    assert.equal(await page.locator(`${selectors.result} img`).count(), 0);
    await screenshot('mobile-success-mocked');
    checks.push('manual-only submission, SSE completion, untrusted output rendered as text');

    scenario = 'http-error';
    await page.locator(selectors.submit).click();
    await page.waitForFunction(selector => document.querySelector(selector)?.textContent.includes('테스트'), selectors.error);
    await waitIdle();
    await screenshot('mobile-http-error-mocked');
    checks.push('HTTP failure shows a retryable error');

    scenario = 'stream-error';
    await page.locator(selectors.submit).click();
    await page.waitForFunction(selector => document.querySelector(selector)?.textContent.includes('연결이 끊어'), selectors.error);
    await waitIdle();
    assert.equal(await page.locator('#copy-btn').isDisabled(), true);
    checks.push('SSE failure restores the form');

    scenario = 'cancel';
    const pendingRequest = page.waitForRequest(request => new URL(request.url()).pathname === '/api/analyze');
    await page.locator(selectors.submit).click();
    await page.waitForFunction(selector => document.querySelector(selector)?.disabled, selectors.submit);
    await pendingRequest;
    await page.locator(selectors.cancel).click();
    await waitIdle();
    assert.match(await page.locator('#analysis-status').textContent(), /중지했습니다/);
    releasePending();
    releasePending = undefined;
    await screenshot('mobile-cancelled-mocked');
    checks.push('cancel aborts an in-flight request and restores the form');

    scenario = 'success';
    await page.locator('#encar-url').fill('fem.encar.com/cars/detail/12345678');
    await page.locator(selectors.submit).click();
    await page.waitForFunction(selector => document.querySelector(selector)?.textContent.includes('테스트 응답'), selectors.result);
    await waitIdle();
    await page.locator('#car-section summary').click();
    await page.getByText('테스트 아반떼', { exact: true }).waitFor();
    assert.equal(submittedBodies.at(-1).url, 'https://fem.encar.com/cars/detail/12345678');
    checks.push('retry after cancellation, scheme-less listing URL normalized, listing details rendered');

    await page.evaluate(() => {
      Object.defineProperty(navigator, 'clipboard', {
        configurable: true,
        value: { writeText: async text => { window.__copiedText = text; } },
      });
    });
    await stageAssessment(
      sse('ai-unavailable', { message: '테스트: AI 의견을 검증하지 못했습니다.' }) +
      sse('done', { aiAccepted: false, elapsedMs: 1500, model: 'test-local' }),
    );
    await page.locator(selectors.submit).click();
    await page.waitForFunction(expected => document.querySelector('#assessment-verdict')?.textContent === expected, assessment.verdict);
    assert.equal(await page.locator(selectors.submit).isDisabled(), true);
    assert.equal(await page.locator('#copy-btn').isEnabled(), true);
    assert.equal(await page.locator('#assessment-one-liner').isVisible(), true);
    assert.equal(await page.locator('#assessment-one-liner-text').textContent(), assessment.oneLiner);
    assert.equal(await page.locator('#checklist-section').isHidden(), true);
    assert.equal(await page.locator('#car-section').evaluate(element => element.open), false);
    assert.equal(await page.locator('#assessment-points li').count(), 3);
    assert.equal(await page.locator('#assessment-questions li').count(), 3);
    assert.equal(await page.locator('#assessment-points img').count(), 0);
    assert.equal(await page.evaluate(() => window.__smokeXss || 0), 0);
    await page.locator('#copy-btn').click();
    assert.equal(await page.evaluate(() => window.__copiedText), assessment.text);
    await page.evaluate(() => window.__finishAssessment());
    await waitIdle();
    assert.equal(await page.locator('#assessment-section').isVisible(), true);
    assert.equal(await page.locator('#assessment-one-liner-text').textContent(), assessment.oneLiner);
    assert.equal(await page.locator('#copy-btn').isEnabled(), true);
    assert.equal(await page.locator('#analysis-output').isHidden(), true);
    assert.equal(await page.locator('#analysis-output').textContent(), '');
    assert.match(await page.locator('#ai-status').textContent(), /검증하지 못했습니다/);
    assert.equal(await page.locator(selectors.error).isHidden(), true);
    await screenshot('mobile-assessment-ai-unavailable-mocked');
    checks.push('assessment appears and copies before AI completes; rejected AI keeps core results, hides duplicate checklist and raw AI');

    await stageAssessment(sse('error', { error: '테스트: 모델 연결이 끊어졌습니다.' }));
    await page.locator(selectors.submit).click();
    await page.waitForFunction(() => typeof window.__finishAssessment === 'function');
    await page.evaluate(() => window.__finishAssessment());
    await waitIdle();
    assert.equal(await page.locator('#assessment-section').isVisible(), true);
    assert.equal(await page.locator('#copy-btn').isEnabled(), true);
    assert.equal(await page.locator(selectors.error).isHidden(), true);
    assert.match(await page.locator('#ai-status').textContent(), /모델 연결이 끊어/);
    assert.equal(await page.locator('#assessment-one-liner').isVisible(), true);
    assert.equal(await page.locator('#assessment-one-liner-text').textContent(), assessment.oneLiner);
    await page.locator('#copy-btn').click();
    assert.equal(await page.evaluate(() => window.__copiedText), assessment.text);
    checks.push('SSE error after assessment preserves the complete core result and copy action');

    await stageAssessment('');
    await page.locator(selectors.submit).click();
    await page.waitForFunction(() => typeof window.__finishAssessment === 'function');
    await page.locator(selectors.cancel).click();
    await waitIdle();
    assert.equal(await page.locator('#assessment-one-liner').isVisible(), true);
    assert.equal(await page.locator('#assessment-one-liner-text').textContent(), assessment.oneLiner);
    await page.locator('#copy-btn').click();
    assert.equal(await page.evaluate(() => window.__copiedText), assessment.text);
    checks.push('one-liner appears before AI, survives rejection, stream failure and cancellation, and remains copyable');

    const untrustedLine = '자, <img src=x onerror="window.__smokeXss=1"> 원문부터 확인하세요.';
    await stageAssessment(sse('done', { aiAccepted: false }), { ...assessment, oneLiner: untrustedLine, text: '' });
    await page.locator(selectors.submit).click();
    await page.waitForFunction(() => typeof window.__finishAssessment === 'function');
    assert.equal(await page.locator('#assessment-one-liner-text').textContent(), untrustedLine);
    assert.equal(await page.locator('#assessment-one-liner img').count(), 0);
    assert.equal(await page.evaluate(() => window.__smokeXss || 0), 0);
    await page.evaluate(() => window.__finishAssessment());
    await waitIdle();
    await page.locator('#copy-btn').click();
    const fallbackCopy = await page.evaluate(() => window.__copiedText);
    assert.equal(fallbackCopy.split(untrustedLine).length - 1, 1);
    checks.push('one-liner is plain text, including HTML, and fallback copy includes it exactly once');

    await stageAssessment(sse('done', { aiAccepted: false }), { ...assessment, oneLiner: undefined, text: '' });
    await page.locator(selectors.submit).click();
    await page.waitForFunction(() => typeof window.__finishAssessment === 'function');
    assert.equal(await page.locator('#assessment-one-liner').isHidden(), true);
    assert.equal(await page.locator('#assessment-one-liner-text').textContent(), '');
    await page.evaluate(() => window.__finishAssessment());
    await waitIdle();
    checks.push('a later assessment without a one-liner clears the preceding vehicle comment');

    const acceptedAnswer = '테스트: 보험 원문과 성능점검기록부를 대조해 보세요.';
    await stageAssessment(sse('token', { text: acceptedAnswer }) +
      sse('done', { aiAccepted: true, elapsedMs: 1500, model: 'test-local' }));
    await page.locator(selectors.submit).click();
    await page.waitForFunction(() => typeof window.__finishAssessment === 'function');
    await page.evaluate(() => window.__finishAssessment());
    await waitIdle();
    assert.equal(await page.locator('#analysis-output').textContent(), acceptedAnswer);
    assert.equal(await page.locator('#analysis-output').isVisible(), true);
    assert.equal(await page.locator('#assessment-one-liner-text').textContent(), assessment.oneLiner);
    await page.locator('#copy-btn').click();
    assert.equal(await page.evaluate(() => window.__copiedText), `${assessment.text}\n\nAI 참고 의견\n\n${acceptedAnswer}`);
    checks.push('accepted AI is shown separately and copied with assessment exactly once');

    for (const width of [320, 390, 768, 1440]) {
      await page.setViewportSize({ width, height: 844 });
      await overflow(`result-${width}`);
    }
    await screenshot('desktop-success-mocked');
    online = false;
    await page.locator('#refresh-status-btn').click();
    await page.waitForFunction(() => document.querySelector('#model-status')?.textContent.includes('테스트: 모델 연결이 끊어졌습니다.'));
    checks.push('model connectivity refresh');
    assert.deepEqual(pageErrors, []);
    assert.deepEqual(unexpectedApiRequests, []);
    assert.deepEqual(overflows, []);
    checks.push('320–1440px layout has no horizontal page overflow or script errors');
    await fs.writeFile(path.join(artifacts, 'summary.json'), JSON.stringify({
      baseUrl, mockedApi: true, browser: browser.version(), checks,
      pageErrors, unexpectedApiRequests, overflows, analyzeRequests: intercepted,
    }, null, 2));
    console.log(JSON.stringify({ status: 'PASS', checks, artifacts }, null, 2));
  } catch (error) {
    await screenshot('failure').catch(() => {});
    console.error(error);
    console.error(JSON.stringify({ pageErrors, unexpectedApiRequests, overflows }, null, 2));
    process.exitCode = 1;
  } finally {
    if (releasePending) releasePending();
    await browser.close();
  }
}

main().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
