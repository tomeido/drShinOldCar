'use strict';

// The same-origin server connects to this phone's LLM; no remote SDK or API key.
document.addEventListener('DOMContentLoaded', () => {
    const byId = (id) => document.getElementById(id);
    const form = byId('analysis-form');
    const urlInput = byId('encar-url');
    const manualInput = byId('manual-details');
    const generateButton = byId('generate-btn');
    const stopButton = byId('stop-btn');
    const retryButton = byId('retry-btn');
    const resultSection = byId('result-section');
    const output = byId('analysis-output');
    const progress = byId('analysis-status');
    const errorMessage = byId('error-message');
    const copyButton = byId('copy-btn');
    const refreshButton = byId('refresh-status-btn');
    let analysisController = null;
    let statusInFlight = false;
    let answer = '';
    let assessmentText = '';
    let aiAccepted = false;
    let copyTimer;

    function showError(message) {
        errorMessage.textContent = message;
        errorMessage.hidden = !message;
    }

    function scrollTo(element) {
        const reduceMotion = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
        element.scrollIntoView({ behavior: reduceMotion ? 'auto' : 'smooth', block: 'start' });
    }

    async function refreshStatus() {
        if (statusInFlight) return;
        statusInFlight = true;
        refreshButton.disabled = true;
        const controller = new AbortController();
        const timeout = setTimeout(() => controller.abort(), 8000);
        try {
            const response = await fetch('/api/status', { signal: controller.signal, cache: 'no-store' });
            if (!response.ok) throw new Error('상태를 확인할 수 없습니다.');
            const status = await response.json();
            const llm = status.llm || {};
            const model = llm.model === 's10e-local' ? 'Qwen3.5 0.8B' : (llm.model || '로컬 AI');
            byId('model-name').textContent = model;
            byId('model-indicator').className = `status-dot ${llm.ready ? 'ready' : 'error'}`;
            byId('model-status').textContent = llm.ready
                ? (status.busy ? '연결됨 · 현재 분석 중입니다.' : '연결됨 · 이 폰에서 바로 분석할 수 있습니다.')
                : (llm.error || '모델에 연결할 수 없습니다. 실행 상태를 확인해 주세요.');
        } catch (_) {
            byId('model-name').textContent = '연결을 확인해 주세요';
            byId('model-indicator').className = 'status-dot error';
            byId('model-status').textContent = '로컬 서버에 연결하지 못했습니다. 잠시 후 다시 확인해 주세요.';
        } finally {
            clearTimeout(timeout);
            refreshButton.disabled = false;
            statusInFlight = false;
        }
    }

    function setLoading(loading) {
        generateButton.disabled = loading;
        generateButton.textContent = loading ? '분석 중입니다…' : '매물 분석하기';
        stopButton.hidden = !loading;
        stopButton.disabled = false;
        retryButton.hidden = loading;
        form.setAttribute('aria-busy', String(loading));
        resultSection.setAttribute('aria-busy', String(loading));
        // Keep the current request's inputs stable while the answer is written.
        for (const input of form.querySelectorAll('input, textarea, select')) input.disabled = loading;
    }

    function displayCar(payload) {
        const car = payload.data;
        const warning = typeof payload.warning === 'string' ? payload.warning : '';
        byId('car-warning').textContent = warning;
        byId('car-warning').hidden = !warning;
        byId('manual-focus-btn').hidden = !warning;
        byId('car-section').hidden = !car;
        byId('car-facts').replaceChildren();
        const sources = byId('car-sources');
        sources.replaceChildren();
        if (car) {
            byId('car-title').textContent = car.title || '매물 정보';
            const labels = { listingSource: '조회 출처', price: '가격', year: '연식', mileage: '주행거리', fuel: '연료', color: '색상', transmission: '변속기', displacement: '배기량', diagnosis: '진단 표시', inspectionDate: '성능점검일', inspection: '성능기록', repairHistory: '수리 표시', usageHistory: '용도 변경', insuranceHistory: '보험 이력' };
            for (const [key, label] of Object.entries(labels)) {
                const value = car[key];
                if (value === undefined || value === null || value === '') continue;
                const term = document.createElement('dt');
                const description = document.createElement('dd');
                term.textContent = label;
                description.textContent = typeof value === 'object' ? JSON.stringify(value) : String(value);
                byId('car-facts').append(term, description);
            }
            for (const [key, label] of [['source', '엔카 매물'], ['inspectionSource', '성능점검기록부'], ['insuranceSource', '보험 이력']]) {
                const href = car[key];
                if (typeof href !== 'string' || !/^https:\/\/fem\.encar\.com\/cars\/(?:detail|report\/(?:inspect|accident))\/[1-9]\d{0,11}$/.test(href)) continue;
                const link = document.createElement('a');
                link.href = href;
                link.target = '_blank';
                link.rel = 'noopener noreferrer';
                link.textContent = label;
                sources.append(link);
            }
        }
        sources.hidden = !sources.childElementCount;
        const checklist = Array.isArray(payload.checklist) ? payload.checklist.filter((item) => typeof item === 'string') : [];
        byId('checklist-section').hidden = Boolean(assessmentText) || checklist.length === 0;
        byId('checklist').replaceChildren();
        for (const item of checklist) {
            const li = document.createElement('li');
            li.textContent = item;
            byId('checklist').append(li);
        }
    }

    function displayAssessment(payload) {
        const verdict = typeof payload.verdict === 'string' ? payload.verdict : '';
        const summary = typeof payload.summary === 'string' ? payload.summary : '';
        const oneLiner = typeof payload.oneLiner === 'string' ? payload.oneLiner.trim() : '';
        const points = Array.isArray(payload.points) ? payload.points.filter((item) => item && typeof item.title === 'string' && typeof item.detail === 'string') : [];
        const questions = Array.isArray(payload.questions) ? payload.questions.filter((item) => typeof item === 'string') : [];
        assessmentText = typeof payload.text === 'string' && payload.text.trim() ? payload.text : [
            '매물 분석 · 확인된 정보 기준', verdict, summary,
            oneLiner ? `닥신식 한마디\n${oneLiner}` : '',
            ...points.map((point) => `${point.title}: ${point.detail}`),
            questions.length ? `다음으로 확인할 것\n${questions.map((question) => `- ${question}`).join('\n')}` : ''
        ].filter(Boolean).join('\n\n');
        byId('assessment-one-liner-text').textContent = oneLiner;
        byId('assessment-one-liner').hidden = !oneLiner;
        byId('assessment-verdict').textContent = verdict;
        byId('assessment-summary').textContent = summary;
        byId('assessment-points').replaceChildren();
        for (const point of points) {
            const item = document.createElement('li');
            item.className = ['fact', 'attention', 'unknown'].includes(point.kind) ? point.kind : 'fact';
            const title = document.createElement('strong');
            const detail = document.createElement('p');
            title.textContent = point.title;
            detail.textContent = point.detail;
            item.append(title, detail);
            byId('assessment-points').append(item);
        }
        byId('assessment-questions').replaceChildren();
        for (const question of questions) {
            const item = document.createElement('li');
            item.textContent = question;
            byId('assessment-questions').append(item);
        }
        byId('assessment-next').hidden = questions.length === 0;
        byId('assessment-section').hidden = false;
        byId('checklist-section').hidden = true;
        copyButton.disabled = false;
    }

    function showAiUnavailable(message) {
        answer = '';
        aiAccepted = false;
        output.textContent = '';
        output.hidden = true;
        byId('ai-section').hidden = false;
        byId('ai-status').textContent = message || 'AI 참고 의견을 제공하지 못했습니다. 위 매물 분석을 확인해 주세요.';
        byId('ai-status').hidden = false;
        byId('result-meta').hidden = true;
        copyButton.disabled = !assessmentText;
    }

    // TextDecoder keeps split UTF-8 characters intact; buffering handles partial
    // event lines, CRLF, multiple data lines, and several events in one chunk.
    async function readEvents(body, onEvent) {
        if (!body) throw new Error('이 브라우저에서 응답을 읽을 수 없습니다.');
        const reader = body.getReader();
        const decoder = new TextDecoder();
        let buffer = '';
        let eventName = 'message';
        let dataLines = [];
        const dispatch = () => {
            if (dataLines.length) {
                let payload;
                try { payload = JSON.parse(dataLines.join('\n')); }
                catch (_) { throw new Error('분석 응답을 읽지 못했습니다. 다시 시도해 주세요.'); }
                onEvent(eventName, payload);
            }
            eventName = 'message';
            dataLines = [];
        };
        const processLine = (line) => {
            if (!line) { dispatch(); return; }
            if (line.startsWith(':')) return;
            const colon = line.indexOf(':');
            const field = colon < 0 ? line : line.slice(0, colon);
            let value = colon < 0 ? '' : line.slice(colon + 1);
            if (value.startsWith(' ')) value = value.slice(1);
            if (field === 'event') eventName = value;
            if (field === 'data') dataLines.push(value);
        };
        try {
            while (true) {
                const { value, done } = await reader.read();
                buffer += done ? decoder.decode() : decoder.decode(value, { stream: true });
                let boundary;
                while ((boundary = buffer.indexOf('\n')) !== -1) {
                    processLine(buffer.slice(0, boundary).replace(/\r$/, ''));
                    buffer = buffer.slice(boundary + 1);
                }
                if (done) {
                    if (buffer) processLine(buffer.replace(/\r$/, ''));
                    dispatch();
                    break;
                }
            }
        } finally {
            // Also closes a stream whose JSON/event handler failed midway.
            await reader.cancel().catch(() => {});
            reader.releaseLock();
        }
    }

    function getRequest() {
        const fields = new FormData(form);
        let url = String(fields.get('url') || '').trim();
        const manualDetails = String(fields.get('manualDetails') || '').trim();
        if (!url && !manualDetails) {
            manualInput.focus();
            throw new Error('엔카 매물 링크 또는 차량 정보를 입력해 주세요.');
        }
        if (!url && manualDetails.length < 10) {
            manualInput.focus();
            throw new Error('차종·연식·주행거리·가격 등 차량 정보를 10자 이상 입력해 주세요.');
        }
        if (url) {
            if (url.startsWith('//')) url = `https:${url}`;
            else if (!/^[a-z][a-z0-9+.-]*:/i.test(url)) url = `https://${url}`;
            let parsed;
            try { parsed = new URL(url); } catch (_) { /* Show the same actionable error below. */ }
            if (!parsed || !['http:', 'https:'].includes(parsed.protocol) ||
                !(parsed.hostname === 'encar.com' || parsed.hostname.endsWith('.encar.com')) ||
                parsed.username || parsed.password || parsed.port) {
                urlInput.focus();
                throw new Error('엔카(encar.com) 매물 주소를 입력해 주세요. 직접 입력만 사용하려면 링크를 지워 주세요.');
            }
            url = parsed.href;
        }
        return { url, manualDetails, includeAi: fields.has('includeAi'), preferences: {
            budget: String(fields.get('budget') || '')
        } };
    }

    async function analyze(event) {
        if (event) event.preventDefault();
        if (analysisController) return;
        showError('');
        let request;
        try { request = getRequest(); } catch (error) { showError(error.message); return; }
        const controller = new AbortController();
        analysisController = controller;
        answer = '';
        assessmentText = '';
        aiAccepted = false;
        output.textContent = '';
        output.hidden = false;
        copyButton.disabled = true;
        byId('copy-status').textContent = '';
        byId('result-meta').hidden = true;
        byId('assessment-section').hidden = true;
        byId('assessment-one-liner').hidden = true;
        byId('assessment-one-liner-text').textContent = '';
        byId('car-section').open = false;
        byId('ai-section').hidden = true;
        byId('ai-status').hidden = true;
        displayCar({ data: null });
        resultSection.hidden = false;
        progress.textContent = '차량 정보를 확인하고 있습니다…';
        setLoading(true);
        scrollTo(resultSection);
        let completed = false;
        try {
            const response = await fetch('/api/analyze', {
                method: 'POST', headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(request), signal: controller.signal
            });
            if (!response.ok) {
                const error = await response.json().catch(() => ({}));
                throw new Error(error.error || `분석을 시작하지 못했습니다. (${response.status})`);
            }
            await readEvents(response.body, (name, payload) => {
                if (name === 'status') progress.textContent = payload.message || '분석 중입니다…';
                if (name === 'car') displayCar(payload);
                if (name === 'assessment') displayAssessment(payload);
                if (name === 'token' && typeof payload.text === 'string') {
                    answer += payload.text;
                    aiAccepted = true;
                    byId('ai-section').hidden = false;
                    byId('ai-status').hidden = true;
                    output.hidden = false;
                    // Model output is always plain text, including any HTML.
                    output.textContent = answer;
                    copyButton.disabled = !assessmentText && !answer.trim();
                }
                if (name === 'ai-unavailable') showAiUnavailable(payload.message);
                if (name === 'error') throw new Error(payload.error || '분석 중 오류가 발생했습니다.');
                if (name === 'done') {
                    completed = true;
                    if (payload.aiAccepted === false && aiAccepted) showAiUnavailable('AI 참고 의견을 제공하지 못했습니다. 위 매물 분석을 확인해 주세요.');
                    progress.textContent = '분석이 완료되었습니다.';
                    const seconds = Number.isFinite(payload.elapsedMs) ? `${Math.max(1, Math.round(payload.elapsedMs / 1000))}초` : '';
                    const model = payload.model === 's10e-local' ? 'Qwen3.5 0.8B' : (payload.model || '로컬 AI');
                    const note = payload.truncated ? '답변 길이 제한으로 일부 내용이 생략될 수 있습니다.' : '입력된 차량 정보를 바탕으로 작성한 참고 의견입니다.';
                    byId('result-meta').textContent = [model, seconds, note, payload.inputShortened ? '긴 입력은 일부만 분석에 사용했습니다.' : ''].filter(Boolean).join(' · ');
                    byId('result-meta').hidden = !aiAccepted;
                }
            });
            if (!completed) throw new Error('응답 연결이 끊겼습니다. 표시된 내용을 확인하고 다시 시도해 주세요.');
            if (!assessmentText && !answer.trim()) throw new Error('모델이 답변을 만들지 못했습니다. 정보를 보완한 뒤 다시 시도해 주세요.');
        } catch (error) {
            if (controller.signal.aborted) {
                progress.textContent = assessmentText ? 'AI 의견 작성을 중지했습니다. 매물 분석은 확인할 수 있습니다.' : (answer ? '분석을 중지했습니다. 지금까지 작성된 내용입니다.' : '분석을 중지했습니다.');
                if (assessmentText) showAiUnavailable('AI 참고 의견 작성을 중지했습니다.');
                else if (!answer) {
                    byId('ai-section').hidden = false;
                    output.textContent = '차량 정보를 수정하거나 다시 분석할 수 있습니다.';
                }
            } else if (assessmentText) {
                progress.textContent = '매물 분석이 완료되었습니다. AI 참고 의견은 불러오지 못했습니다.';
                showAiUnavailable(error.message);
            } else {
                showError(error.message || '분석에 실패했습니다. 잠시 후 다시 시도해 주세요.');
                progress.textContent = answer ? '분석이 끝나지 않았습니다. 아래는 일부 결과입니다.' : '분석을 완료하지 못했습니다.';
                if (!answer) {
                    byId('ai-section').hidden = false;
                    output.textContent = error.message || '잠시 후 다시 시도해 주세요.';
                }
                byId('result-meta').hidden = true;
            }
        } finally {
            analysisController = null;
            setLoading(false);
            copyButton.disabled = !assessmentText && !(aiAccepted && answer.trim());
            refreshStatus();
        }
    }

    form.addEventListener('submit', analyze);
    retryButton.addEventListener('click', analyze);
    stopButton.addEventListener('click', () => {
        if (!analysisController) return;
        stopButton.disabled = true;
        progress.textContent = '분석을 중지하고 있습니다…';
        analysisController.abort();
    });
    refreshButton.addEventListener('click', refreshStatus);
    manualInput.addEventListener('input', () => {
        byId('manual-count').textContent = `${manualInput.value.length.toLocaleString('ko-KR')} / 1,200`;
    });
    byId('manual-focus-btn').addEventListener('click', () => {
        if (analysisController) {
            analysisController.abort();
            for (const input of form.querySelectorAll('input, textarea, select')) input.disabled = false;
        }
        manualInput.focus({ preventScroll: true });
        scrollTo(manualInput);
    });
    copyButton.addEventListener('click', async () => {
        const aiText = aiAccepted && answer.trim() ? `AI 참고 의견\n\n${answer}` : '';
        if (!assessmentText && !aiText) return;
        const checklist = !assessmentText ? Array.from(byId('checklist').children, (li) => `- ${li.textContent}`).join('\n') : '';
        const text = [assessmentText, aiText, checklist ? `확인할 항목\n${checklist}` : ''].filter(Boolean).join('\n\n');
        try {
            if (navigator.clipboard && window.isSecureContext) {
                await navigator.clipboard.writeText(text);
            } else {
                const field = document.createElement('textarea');
                field.value = text;
                field.setAttribute('aria-label', '복사할 분석 결과');
                field.style.position = 'fixed';
                field.style.opacity = '0';
                document.body.append(field);
                field.select();
                const copied = document.execCommand('copy');
                field.remove();
                copyButton.focus();
                if (!copied) throw new Error('copy failed');
            }
            byId('copy-status').textContent = '분석 결과를 복사했습니다.';
        } catch (_) {
            byId('copy-status').textContent = '복사 권한이 없습니다. 결과 텍스트를 길게 눌러 복사해 주세요.';
        }
        clearTimeout(copyTimer);
        copyTimer = setTimeout(() => { byId('copy-status').textContent = ''; }, 4000);
    });
    refreshStatus();
});
