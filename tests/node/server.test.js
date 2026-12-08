'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { once } = require('node:events');
const { createHash } = require('node:crypto');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const { createApp, validateInput, buildMessages, fitMessages, readSse, configFromEnv } = require('../../server');
const config = {host:'127.0.0.1',port:3010,baseUrl:'http://127.0.0.1:8082/v1',model:'s10e-local',key:'test-key',keyFile:'',timeoutMs:3000,maxTokens:256};
const sample = { manualDetails:'기아 레이 2023년식 1130만원 75000km, 보험 이력 미확인', preferences:{budget:'1500만원',usage:'출퇴근',risk:'보수적'} };
const car = {title:'기아 레이',price:'1,130만원',year:'2023년형',mileage:'75,422km'};
function json(data, status=200) {return new Response(JSON.stringify(data),{status,headers:{'Content-Type':'application/json'}});}
function fakeLlm(calls=[]) {
    return async (url, opts={}) => {
        calls.push({url,opts});
        if(url.endsWith('/models')) return json({data:[{id:config.model}]});
        if(url.endsWith('/apply-template')) return json({prompt:JSON.parse(opts.body).messages.map(x=>x.content).join('\n')});
        if(url.endsWith('/tokenize')) return json({tokens:Array(500).fill(1)});
        if(url.endsWith('/chat/completions')) return new Response('data: {"choices":[{"delta":{"content":"보험 기록만으로 수리 여부를 판단하지 말고 성능기록 원문을 함께 확인하세요."}}]}\n\ndata: {"choices":[{"delta":{},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n');
        throw new Error('Unexpected request '+url);
    };
}
async function running(t, options={}) {
    const server=createApp({config,fetchImpl:fakeLlm(),fetchCar:async()=>car,...options});
    server.listen(0,'127.0.0.1');
    await once(server,'listening');
    t.after(()=>new Promise(resolve=>{server.close(resolve);server.closeAllConnections();}));
    return {server, base:'http://127.0.0.1:'+server.address().port};
}
const post=(base, body=sample, headers={})=>fetch(base+'/api/analyze',{method:'POST',headers:{'Content-Type':'application/json',...headers},body:JSON.stringify(body)});
const publicDomain='drshin.tomei.dpdns.org';
const publicConfig={...config,publicOrigins:[`http://${publicDomain}`,`https://${publicDomain}`]};
// Use node:http so these tests send the exact Host header seen behind the tunnel.
function hostRequest(base, {host=publicDomain,origin,path='/',body,headers={}}={}) {
    return new Promise((resolve,reject)=>{
        const request=http.request(base+path,{
            method:body===undefined?'GET':'POST',
            headers:{Host:host,...(origin?{Origin:origin}:{}),...(body===undefined?{}:{'Content-Type':'application/json'}),...headers}
        },response=>{
            let text='';response.setEncoding('utf8');response.on('data',chunk=>{text+=chunk;});
            response.on('end',()=>resolve({status:response.statusCode,headers:response.headers,text}));
            response.on('error',reject);
        });
        request.on('error',reject);
        request.end(body===undefined?undefined:JSON.stringify(body));
    });
}

test('public origins default to local-only and normalize explicit HTTP(S) origins',()=>{
    assert.deepEqual(configFromEnv({}).publicOrigins,[]);
    assert.deepEqual(configFromEnv({PUBLIC_ORIGINS:' , '}).publicOrigins,[]);
    const configured=configFromEnv({PUBLIC_ORIGINS:` http://${publicDomain}, https://DRSHIN.TOMEI.DPDNS.ORG:443/, https://${publicDomain} `});
    assert.deepEqual(configured.publicOrigins,publicConfig.publicOrigins);
});
test('public origins reject invalid URLs, credentials, paths and wildcard hosts',()=>{
    for(const origin of [publicDomain,'ftp://'+publicDomain,`https://user:pass@${publicDomain}`,`https://${publicDomain}/api`,
        `https://${publicDomain}/?next=attacker`, `https://${publicDomain}/#section`, `https://*.${publicDomain}`]) {
        assert.throws(()=>configFromEnv({PUBLIC_ORIGINS:origin}),/PUBLIC_ORIGINS/,origin);
    }
});
test('input rejects malformed URLs, excessive data and wrong preference types',()=>{
    for(const input of [{},{url:'https://encar.com.attacker.invalid/cars/detail/123'},{url:'file:///etc/passwd'},{manualDetails:'x'.repeat(1201)},{manualDetails:sample.manualDetails,preferences:{budget:{}}}]) assert.throws(()=>validateInput(input));
    assert.equal(validateInput(sample).manualDetails,sample.manualDetails);
    assert.ok(validateInput({url:'fem.encar.com/cars/detail/42569106'}).url);
});
test('prompt includes evidence limits and labels unverified user information',()=>{
    const messages=buildMessages(validateInput(sample),car);
    assert.match(messages[0].content,/추측하지/);
    assert.match(messages[1].content,/검증 전/);
    assert.match(messages[1].content,/기아 레이/);
    assert.doesNotMatch(messages[1].content,/http/);
});
test('SSE parser preserves split UTF-8 tokens and CRLF',async()=>{
    const bytes=new TextEncoder().encode('data: {"text":"안녕"}\r\n\r\ndata: [DONE]');
    const body=new ReadableStream({start(controller){for(const byte of bytes)controller.enqueue(Uint8Array.of(byte));controller.close();}});
    const output=[];for await(const line of readSse(body))output.push(line);
    assert.deepEqual(output,['{"text":"안녕"}','[DONE]']);
});
test('context budget shortens user data and preserves system instructions',async()=>{
    let counts=0;
    const request=async(url,opts)=>url.endsWith('/apply-template')?json({prompt:JSON.parse(opts.body).messages[1].content}):json({tokens:Array(++counts===1?2500:900).fill(1)});
    const messages=buildMessages(validateInput(sample),car);
    const fitted=await fitMessages(messages,config,{},new AbortController().signal,request);
    assert.equal(fitted.shortened,true);
    assert.equal(fitted.messages[0].content,messages[0].content);
    assert.equal(fitted.messages[1].content.split('사용자 기재')[0],messages[1].content.split('사용자 기재')[0]);
    assert.ok(fitted.messages[1].content.length<messages[1].content.length);
});
test('serves app and health, but no source files or key paths',async t=>{
    const {base}=await running(t);
    const home=await fetch(base);assert.equal(home.status,200);assert.match(await home.text(),/lang="ko"/);
    assert.equal((await fetch(base+'/health')).status,200);
    for(const name of ['/server.js','/.env','/.git/config','/llm/s10e-local-llm/run/api.key'])assert.equal((await fetch(base+name)).status,404);
});
test('page references current scripts and styles at URLs matching their content hashes',async t=>{
    const {base}=await running(t);
    const home=await fetch(base);
    const html=await home.text();
    for(const [filename,pattern,type] of [
        ['script.js',/<script\b[^>]*\bsrc="(\/assets\/script\.([a-f0-9]{12})\.js)"/,/text\/javascript/],
        ['style.css',/<link\b[^>]*\bhref="(\/assets\/style\.([a-f0-9]{12})\.css)"/,/text\/css/]
    ]) {
        const reference=html.match(pattern);
        assert.ok(reference,`page must reference a content-versioned ${filename}`);
        const response=await fetch(base+reference[1]);
        assert.equal(response.status,200,reference[1]);
        assert.match(response.headers.get('content-type'),type);
        assert.match(response.headers.get('cache-control'),/\bimmutable\b/);
        const content=Buffer.from(await response.arrayBuffer());
        assert.deepEqual(content,readFileSync(path.join(__dirname,'../..',filename)));
        assert.equal(createHash('sha256').update(content).digest('hex').slice(0,12),reference[2]);
        const wrongHash=(reference[2][0]==='0'?'1':'0')+reference[2].slice(1);
        assert.equal((await fetch(base+reference[1].replace(reference[2],wrongHash))).status,404);
    }
});
test('HTML and unversioned asset URLs cannot retain an earlier deployment',async t=>{
    const {base}=await running(t);
    for(const pathname of ['/','/index.html','/script.js','/style.css']) {
        const response=await fetch(base+pathname);
        assert.equal(response.status,200,pathname);
        assert.match(response.headers.get('cache-control'),/\bno-store\b/,pathname);
        await response.arrayBuffer();
    }
});
test('blocks requests from other website origins',async t=>{
    const {base}=await running(t);
    const response=await post(base,sample,{Origin:'https://unrelated.example'});
    assert.equal(response.status,403);
});
test('public domain is rejected unless explicitly configured',async t=>{
    const {base}=await running(t);
    assert.equal((await hostRequest(base)).status,403);
});
test('configured public domain serves app and status through an HTTP tunnel',async t=>{
    const {base}=await running(t,{config:publicConfig});
    const home=await hostRequest(base);assert.equal(home.status,200);assert.match(home.text,/lang="ko"/);
    const status=await hostRequest(base,{path:'/api/status'});assert.equal(status.status,200);assert.equal(JSON.parse(status.text).llm.ready,true);
});
for(const protocol of ['http','https'])test(`configured ${protocol} public origin streams analysis through an HTTP tunnel`,async t=>{
    const {base}=await running(t,{config:publicConfig});
    const response=await hostRequest(base,{path:'/api/analyze',origin:`${protocol}://${publicDomain}`,body:sample});
    assert.equal(response.status,200);assert.match(response.headers['content-type'],/text\/event-stream/);
    assert.match(response.text,/event: token/);assert.match(response.text,/event: done/);
});
test('public domain configuration preserves local app and same-origin analysis',async t=>{
    const {base}=await running(t,{config:publicConfig});
    assert.equal((await fetch(base)).status,200);
    const response=await post(base,sample,{Origin:base});
    assert.equal(response.status,200);assert.match(await response.text(),/event: done/);
    const localOrigin=`http://localhost:${new URL(base).port}`;
    const local=await hostRequest(base,{host:new URL(localOrigin).host,path:'/api/analyze',origin:localOrigin,body:sample});
    assert.equal(local.status,200);assert.match(local.text,/event: done/);
});
test('public domain matching rejects suffixes and unrelated origins',async t=>{
    const calls=[];const {base}=await running(t,{config:publicConfig,fetchImpl:fakeLlm(calls)});
    for(const host of [`${publicDomain}.attacker.invalid`,`attacker.${publicDomain}`]) {
        const response=await hostRequest(base,{host,path:'/api/analyze',origin:`https://${publicDomain}`,body:sample});
        assert.equal(response.status,403,host);
    }
    for(const origin of ['https://unrelated.example',`https://${publicDomain}.attacker.invalid`,`https://attacker.${publicDomain}`]) {
        const response=await hostRequest(base,{path:'/api/analyze',origin,body:sample});
        assert.equal(response.status,403,origin);
    }
    assert.equal(calls.length,0);
});
test('forwarded headers cannot grant access to an unconfigured host or origin',async t=>{
    const calls=[];const {base}=await running(t,{config:publicConfig,fetchImpl:fakeLlm(calls)});
    const forwarded={'X-Forwarded-Host':publicDomain,'X-Forwarded-Proto':'https',Forwarded:`host=${publicDomain};proto=https`};
    assert.equal((await hostRequest(base,{host:'attacker.invalid',headers:forwarded})).status,403);
    const response=await hostRequest(base,{path:'/api/analyze',origin:'https://attacker.invalid',body:sample,headers:forwarded});
    assert.equal(response.status,403);assert.equal(calls.length,0);
});
test('status detects model and never exposes the key',async t=>{
    const {base}=await running(t);
    const response=await fetch(base+'/api/status');
    const body=await response.text();assert.doesNotMatch(body,/test-key/);assert.equal(JSON.parse(body).llm.ready,true);
});
test('status exposes unavailable model without leaking upstream details',async t=>{
    const {base}=await running(t,{fetchImpl:async()=>{throw new Error('private detail');}});
    const response=await fetch(base+'/api/status');const body=await response.text();
    assert.equal(JSON.parse(body).llm.ready,false);assert.doesNotMatch(body,/private detail/);
});
test('manual input streams a genuine model request with bounded output',async t=>{
    const calls=[];const {base}=await running(t,{fetchImpl:fakeLlm(calls)});
    const response=await post(base);assert.equal(response.status,200);
    const body=await response.text();assert.match(body,/event: token/);assert.match(body,/보험 기록만으로 수리 여부를 판단하지 말고/);assert.match(body,/event: done/);
    const request=calls.find(x=>x.url.endsWith('/chat/completions'));
    const payload=JSON.parse(request.opts.body);assert.equal(payload.max_tokens,256);assert.equal(payload.chat_template_kwargs.enable_thinking,false);
    assert.equal(request.opts.headers.Authorization,'Bearer test-key');
    assert.doesNotMatch(body,/test-key/);
});
test('analysis-only requests finish with a report and never call the model',async t=>{
    const calls=[];
    const {base}=await running(t,{fetchImpl:fakeLlm(calls)});
    const response=await post(base,{...sample,includeAi:false});
    const events=await response.text();
    assert.match(events,/event: assessment/);
    assert.match(events,/event: done/);
    assert.doesNotMatch(events,/event: token|event: ai-unavailable/);
    assert.equal(calls.length,0);
    assert.equal((await post(base,{...sample,includeAi:'false'})).status,400);
});
test('car crawling failure with no manual input never asks model to invent data',async t=>{
    const calls=[];const {base}=await running(t,{fetchImpl:fakeLlm(calls),fetchCar:async()=>{throw new Error('매물 정보 없음');}});
    const response=await post(base,{url:'https://fem.encar.com/cars/detail/42569106'});
    const body=await response.text();assert.match(body,/event: error/);assert.match(body,/직접 입력/);assert.doesNotMatch(body,/event: done/);
    assert.equal(calls.length,0);
});
test('car crawling failure can fall back to clearly labeled manual data',async t=>{
    const {base}=await running(t,{fetchCar:async()=>{throw new Error('매물 정보 없음');}});
    const response=await post(base,{...sample,url:'https://fem.encar.com/cars/detail/42569106'});
    const body=await response.text();assert.match(body,/매물 정보 없음/);assert.match(body,/event: done/);
});
test('invalid JSON and oversized input return useful errors',async t=>{
    const {base}=await running(t);
    const invalid=await fetch(base+'/api/analyze',{method:'POST',headers:{'Content-Type':'application/json'},body:'{'});assert.equal(invalid.status,400);
    const tooLong=await post(base,{manualDetails:'x'.repeat(1201)});assert.equal(tooLong.status,400);
    assert.equal((await post(base,{})).status,400);
});
test('upstream failure releases inference slot for a later retry',async t=>{
    const normal=fakeLlm();let failed=false;
    const {base}=await running(t,{fetchImpl:async(url,opts)=>{if(url.endsWith('/chat/completions')&&!failed){failed=true;return json({error:'private'},500);}return normal(url,opts);}});
    const first=await (await post(base)).text();assert.match(first,/event: error/);assert.doesNotMatch(first,/private/);
    const second=await (await post(base)).text();assert.match(second,/event: done/);
});
test('unterminated upstream stream is reported as failure',async t=>{
    const normal=fakeLlm();const {base}=await running(t,{fetchImpl:async(url,opts)=>url.endsWith('/chat/completions')?new Response('data: {"choices":[{"delta":{"content":"partial"}}]}\n\n'):normal(url,opts)});
    const body=await (await post(base)).text();assert.match(body,/event: error/);assert.doesNotMatch(body,/event: done/);
});
test('an occupied model slot still returns the second assessment and disconnect aborts upstream',async t=>{
    let started;const upstreamStarted=new Promise(resolve=>{started=resolve;});let upstreamSignal;
    const normal=fakeLlm();
    const {base}=await running(t,{fetchImpl:async(url,opts)=>{
        if(!url.endsWith('/chat/completions'))return normal(url,opts);
        upstreamSignal=opts.signal;started();
        return new Promise((resolve,reject)=>opts.signal.addEventListener('abort',()=>reject(opts.signal.reason),{once:true}));
    }});
    const controller=new AbortController();
    const first=await fetch(base+'/api/analyze',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(sample),signal:controller.signal});
    await upstreamStarted;
    const second=await post(base);
    assert.equal(second.status,200);
    const events=await second.text();
    assert.match(events,/event: assessment/);
    assert.match(events,/event: ai-unavailable/);
    assert.match(events,/event: done/);
    assert.doesNotMatch(events,/event: token/);
    controller.abort();await first.body.cancel().catch(()=>{});
    for(let i=0;i<30&&!upstreamSignal.aborted;i++)await new Promise(resolve=>setTimeout(resolve,20));
    assert.equal(upstreamSignal.aborted,true);
    const health=await (await fetch(base+'/health')).json();assert.equal(health.busy,false);
});

test('unreliable generated text is withheld while the factual assessment remains available',async t=>{
 const normal=fakeLlm();
 const {base}=await running(t,{fetchImpl:async(url,opts)=>url.endsWith('/chat/completions')?new Response('data: {"choices":[{"delta":{"content":"매물 가격은 9만원이며 안심하고 구입하셔도 좋습니다."}}]}\n\ndata: {"choices":[{"delta":{},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n'):normal(url,opts)});
 const body=await (await post(base)).text();
 assert.match(body,/event: assessment/);assert.match(body,/event: ai-unavailable/);assert.match(body,/"aiAccepted":false/);
 assert.doesNotMatch(body,/event: token|매물 가격은 9만원/);assert.match(body,/event: done/);
 const report=JSON.parse(body.match(/event: assessment\ndata: ([^\n]+)/)[1]);
 assert.match(report.oneLiner,/^자,/);
 assert.equal(report.text.split(report.oneLiner).length-1,1);
});
test('unavailable AI leaves the already delivered assessment intact',async t=>{
 const normal=fakeLlm();
 const {base}=await running(t,{fetchImpl:async(url,opts)=>url.endsWith('/chat/completions')?json({error:'unavailable'},503):normal(url,opts)});
 const body=await (await post(base)).text();
 assert.ok(body.indexOf('event: assessment')>=0);assert.ok(body.indexOf('event: error')>body.indexOf('event: assessment'));
 assert.doesNotMatch(body,/event: token/);
 const report=JSON.parse(body.match(/event: assessment\ndata: ([^\n]+)/)[1]);
 assert.match(report.oneLiner,/^자,/);
 assert.equal(report.text.split(report.oneLiner).length-1,1);
});
