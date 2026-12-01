import {test,after,beforeEach} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,writeFileSync,readFileSync,chmodSync,rmSync,symlinkSync,mkdirSync,existsSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {detectAgyVersion,resolveAgyBinary,chatAgyCli,listAgyCliModels,agyError,agyStatus} from '../server/antigravity-cli.js';
class LlmError extends Error {constructor(kind,message,opts={}){super(message);this.kind=kind;Object.assign(this,opts);}}
const root=mkdtempSync(join(tmpdir(),'sigma-agy-test-'));const bin=join(root,'agy.js');
const original={...process.env};const originalFetch=globalThis.fetch;process.env.HOME=root;
writeFileSync(bin,`#!/usr/bin/env node
if(process.argv.includes('--version')) {console.log(process.env.TEST_VERSION || '1.5.3');process.exit(0);}
if(process.argv.includes('models')){console.log('gemini-4-argon-low\\tGemini 4 Argon (Low)');process.exit(0);}
if(process.argv.includes('acp')){const fs=await import('node:fs');const path=await import('node:path');const args=process.argv.slice(2);const log=args[args.indexOf('--log-file')+1];const agent=args[args.indexOf('--agent')+1];const mode=process.env.TEST_MODE;const sid='aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee';
const out=m=>console.log(JSON.stringify({jsonrpc:'2.0',...m}));const upd=u=>out({method:'session/update',params:{sessionId:sid,update:u}});
const rl=(await import('node:readline')).createInterface({input:process.stdin});
for await(const line of rl){const m=JSON.parse(line);
if(m.method==='initialize')out({id:m.id,result:{protocolVersion:1,agentCapabilities:{promptCapabilities:{image:mode!=='acp-noimage'}}}});
else if(m.method==='session/new'){fs.writeFileSync(log,mode==='fallback'?'Agent \"'+agent+'\" not found, falling back to default\\nCreating new cascade trajectory (agentScript=false)':'Creating new cascade trajectory (agentScript=true)');const dir=path.join(process.env.AGY_DATA_DIR,'conversations');fs.mkdirSync(dir,{recursive:true});fs.writeFileSync(path.join(dir,sid+'.db'),'x');out({id:m.id,result:{sessionId:sid}});}
else if(m.method==='session/set_model'){if(process.env.TEST_ACP_CAPTURE)fs.writeFileSync(process.env.TEST_ACP_CAPTURE+'.model',m.params.modelId);out({id:m.id,result:{}});}
else if(m.method==='session/prompt'){if(process.env.TEST_ACP_CAPTURE)fs.writeFileSync(process.env.TEST_ACP_CAPTURE,JSON.stringify({blocks:m.params.prompt,agent}));
 if(mode==='unsafe-tool'){upd({sessionUpdate:'tool_call',toolCallId:'t1',title:'run_command',kind:'execute',status:'pending'});continue;}
 if(mode==='permission'){out({id:99,method:'session/request_permission',params:{sessionId:sid}});continue;}
 if(mode==='refusal'){out({id:m.id,result:{stopReason:'refusal'}});continue;}
 if(mode==='hang')continue;
 upd({sessionUpdate:'tool_call',toolCallId:'t0',title:'manage_task',kind:'other',status:'completed'});
 upd({sessionUpdate:'agent_thought_chunk',content:{type:'text',text:'thought'}});
 upd({sessionUpdate:'agent_message_chunk',content:{type:'text',text:'Mo'}});upd({sessionUpdate:'agent_message_chunk',content:{type:'text',text:'on'}});
 out({id:m.id,result:{stopReason:'end_turn',usage:{inputTokens:30,outputTokens:2,thoughtTokens:1,cachedReadTokens:0,totalTokens:33}}});}
else if(m.method==='session/close'){out({id:m.id,result:{}});process.exit(0);}
else if(m.id!=null&&m.method)out({id:m.id,error:{code:-32601,message:'unknown '+m.method}});}
process.exit(0);}
let input='';for await(const c of process.stdin)input+=c;
const emit=e=>console.log(JSON.stringify(e));
const mode=process.env.TEST_MODE;
if(mode==='capture' && !input.includes('Moon'))process.exit(9);
const args=process.argv.slice(2);const log=args[args.indexOf('--log-file')+1];
if(log) { const fs=await import('node:fs');fs.writeFileSync(log,mode==='fallback'?'Starting new conversation (agent=false)':'Starting new conversation (agent=true)'); }
emit({event:'init'});
if(mode==='unsafe-tool'){emit({event:'step_update',step_update:{step_type:'tool',tool_name:'run_command'}});setInterval(()=>{},1000);await new Promise(()=>{});}
if(mode==='failure'){emit({event:'result',result:{status:'ERROR',response:'',error:{code:429,status:'RESOURCE_EXHAUSTED',message:'quota exhausted'}}});process.exit(3);}
if(mode==='oauth'){emit({event:'result',result:{status:'ERROR',response:'',error:'OAuth authentication required'}});process.exit(1);}
if(mode==='response-error'){emit({event:'result',result:{status:'ERROR',response:'Unsupported client version'}});process.exit(1);}
if(mode==='stderr-quota'){console.error('AGY_ERROR: '+JSON.stringify({error_code:429,status:'RESOURCE_EXHAUSTED',short_error:'Individual quota reached'}));emit({event:'result',result:{status:'ERROR',error:'Individual quota reached'}});process.exit(3);}
if(mode==='broken')process.exit(4);
if(mode==='truncated'){emit({event:'step_update',step_update:{step_type:'agent_response',text_delta:'partial'}});process.exit(0);}
if(mode==='hang'){setInterval(()=>{},1000);await new Promise(()=>{});}
emit({event:'step_update',step_update:{step_type:'tool',tool_name:'manage_task',text_delta:'must not narrate'}});
emit({event:'step_update',step_update:{step_type:'agent_response',thinking_delta:'thought',text_delta:'Moon'}});
emit({event:'step_update',step_update:{step_type:'agent_response',state:'DONE',thinking:'thought'}});
emit({event:'result',result:{conversation_id:mode==='cleanup'?'11111111-2222-3333-4444-555555555555':undefined,status:'SUCCESS',response:'Moon',usage:{input_tokens:20,output_tokens:2,thinking_tokens:1,total_tokens:22}}});
`);chmodSync(bin,0o700);
after(()=>{globalThis.fetch=originalFetch;for(const k of Object.keys(process.env))if(!(k in original))delete process.env[k];Object.assign(process.env,original);rmSync(root,{recursive:true,force:true});});
let req,profile,fetchCalls;
beforeEach(()=>{process.env.AGY_PATH=bin;process.env.AGY_DATA_DIR=root;delete process.env.TEST_ACP_CAPTURE;delete process.env.TEST_MODE;delete process.env.TEST_VERSION;profile={};req={model:'gemini-test',messages:[{role:'system',content:'Character: the keeper.\nNarrate softly.'},{role:'user',content:'Moon'},{role:'assistant',content:'Silver.'},{role:'user',content:'Continue.'}],params:{stop:['END']}};
// The adapter must never make network requests itself: agy owns its sign-in (Antigravity Terms §6a).
fetchCalls=[];globalThis.fetch=async url=>{fetchCalls.push(String(url));throw new Error('unexpected fetch '+url);};});
const chat=()=>chatAgyCli(profile,req,AbortSignal.timeout(3000),LlmError);
test('version comes from executable and refreshes after replacement',()=>{assert.equal(detectAgyVersion(),'1.5.3');process.env.TEST_VERSION='1.5.4';assert.equal(detectAgyVersion(),'1.5.4');process.env.TEST_VERSION='nonsense';assert.equal(detectAgyVersion(),null);});
test('Node shebang resolves through symlink using node; native Termux launcher stays intact',()=>{const link=join(root,'link');symlinkSync(bin,link);process.env.AGY_PATH=link;assert.equal(resolveAgyBinary().command,process.execPath);const sh=join(root,'termux-agy');writeFileSync(sh,'#!/data/data/com.termux/files/usr/bin/bash\n');chmodSync(sh,0o700);process.env.AGY_PATH=sh;assert.equal(resolveAgyBinary().command,sh);});
test('broken interpreter process error is reported',async()=>{const broken=join(root,'broken');writeFileSync(broken,'#!/sigma/nonexistent/interpreter\n');chmodSync(broken,0o700);process.env.AGY_PATH=broken;assert.equal(detectAgyVersion(),null);await assert.rejects(chat(),/ENOENT/);});
test('subprocess stdin, agent-only streaming, reasoning, usage, no network of its own',async()=>{process.env.TEST_MODE='capture';const r=await chat();assert.equal(r.content,'Moon');assert.equal(r.reasoning,'thought');assert.equal(r.usage.total_tokens,22);assert.equal(r.usage.completion_tokens,2);assert.deepEqual(fetchCalls,[]);});
test('a stray Google token in the profile key is ignored and never sent',async()=>{profile={api_key:'ya29.should-not-be-used'};assert.equal((await chat()).content,'Moon');assert.deepEqual(fetchCalls,[]);});
for(const [mode,pattern]of [['failure',/429/],['oauth',/OAuth/],['response-error',/Unsupported client/],['broken',/exited/],['truncated',/ended without a reply/],['stderr-quota',/RESOURCE_EXHAUSTED/]])test('subprocess failure '+mode,async()=>{process.env.TEST_MODE=mode;await assert.rejects(chat(),pattern);});
test('subprocess abort never returns successful completion',async()=>{process.env.TEST_MODE='hang';const controller=new AbortController();const work=chatAgyCli(profile,req,controller.signal,LlmError);setTimeout(()=>controller.abort(),80);await assert.rejects(work,e=>e.name==='AbortError');});
test('models come from the CLI',async()=>{assert.deepEqual(await listAgyCliModels(),[{id:'gemini-4-argon-low'}]);assert.deepEqual(fetchCalls,[]);});
test('quota exhaustion preserves structured details and disables retry',()=>{const e=agyError({error_code:429,status:'RESOURCE_EXHAUSTED',message:'Individual quota reached'},LlmError,429);assert.equal(e.kind,'quota');assert.equal(e.retryable,false);assert.equal(e.status,429);});
test('explicit missing executable does not silently select another installation',async()=>{process.env.AGY_PATH=join(root,'missing');assert.equal(resolveAgyBinary(),null);assert.equal(detectAgyVersion(),null);await assert.rejects(chat(),/not found/);});
test('status comes from the CLI alone: no token path, login or quota claims',async()=>{const s=await agyStatus();assert.equal(s.installed,true);assert.equal(s.loggedIn,null);assert.equal(s.authState,'unknown');assert.equal('tokenPath' in s,false);assert.equal('pools' in s,false);assert.deepEqual(fetchCalls,[]);});
test('model discovery needs no account context and no stored mode',async()=>{
 const {register}=await import('../server/index.js');const adapters=[];
 register({get:()=>{}},{llm:{kit:{LlmError},registerAdapter:a=>adapters.push(a)},hooks:{add:()=>{}}});
 const models=await adapters[2].listModels({id:'cold-profile'});assert.equal(models[0].id,'gemini-4-argon-low');assert.deepEqual(fetchCalls,[]);
});
test('a saved legacy direct mode is ignored: generation still runs the isolated CLI',async()=>{
 const {register}=await import('../server/index.js');const adapters=[],db={};
 register({get:()=>{}},{llm:{kit:{LlmError},registerAdapter:a=>adapters.push(a)},hooks:{add:(name,fn)=>fn({},{db,profileId:'p'})},setting:(_db,key)=>key==='antigravityMode'?'direct':undefined});
 process.env.TEST_MODE='capture';assert.equal((await adapters[2].chat({id:'p'},req,AbortSignal.timeout(3000))).content,'Moon');assert.deepEqual(fetchCalls,[]);
});

test('subprocess deletes only its own SQLite/protobuf conversation and sidecars',async()=>{
 const id='11111111-2222-3333-4444-555555555555',dir=join(root,'conversations'),brain=join(root,'brain',id);
 mkdirSync(dir,{recursive:true});mkdirSync(brain,{recursive:true});
 const suffixes=['.pb','.db','.db-wal','.db-shm','.db-journal'];
 for(const suffix of suffixes)writeFileSync(join(dir,id+suffix),'test artifact');
 const existing=join(dir,'22222222-2222-3333-4444-555555555555.db');writeFileSync(existing,'existing conversation');
 process.env.TEST_MODE='cleanup';await chat();
 for(const suffix of suffixes)assert.equal(existsSync(join(dir,id+suffix)),false);
 assert.equal(existsSync(brain),false);assert.equal(existsSync(existing),true);
});

test('upstream fallback protection rejects a default-agent launch',async()=>{process.env.TEST_MODE='fallback';await assert.rejects(chat(),/fell back to its full coding agent/);});
test('upstream tool guard rejects command execution',async()=>{process.env.TEST_MODE='unsafe-tool';await assert.rejects(chat(),/tried to use a tool/);});
test('CLI mode enforces stops across the upstream completion writer',async()=>{req.params.stop=['on'];assert.equal((await chat()).content,'Mo');});
test('CLI port retains upstream invalid-model HTTP classification',async()=>{req.model='bad model; echo';await assert.rejects(chat(),e=>e.kind==='bad_request'&&e.status===400);});

// Picture turns: `agy acp` with the same isolated agent (print mode reads text only).
const png=n=>({mediaType:'image/png',data:Buffer.from('png'+n).toString('base64')});
const acpCapture=()=>{const f=join(root,'acp-capture.json');process.env.TEST_ACP_CAPTURE=f;return ()=>JSON.parse(readFileSync(f,'utf8'));};
test('a picture turn goes through ACP with labelled images, reasoning, usage and session cleanup',async()=>{
 const read=acpCapture();req.messages[1].images=[png(1)];req.messages[3].images=[png(2),png(3)];
 const r=await chat();assert.equal(r.content,'Moon');assert.equal(r.reasoning,'thought');assert.equal(r.usage.total_tokens,32);
 const {blocks,agent}=read();assert.equal(agent,'st-subscriptions-chat');assert.equal(readFileSync(process.env.TEST_ACP_CAPTURE+'.model','utf8'),'gemini-test');
 assert.match(blocks[0].text,/Moon\n\[Image 1\][\s\S]*Continue\.\n\[Image 2\] \[Image 3\]/);
 assert.deepEqual(blocks.slice(1).map(b=>b.type==='image'?b.data:b.text),['[Image 1]',png(1).data,'[Image 2]',png(2).data,'[Image 3]',png(3).data]);
 assert.equal(blocks[2].mimeType,'image/png');
 await new Promise(r=>setTimeout(r,300));assert.equal(existsSync(join(root,'conversations','aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee.db')),false);assert.deepEqual(fetchCalls,[]);
});
test('Sigma\'s picture Check (two pictures, one message) reaches the model in order',async()=>{
 const read=acpCapture();req.messages=[{role:'user',content:'Name the colours in order.',images:[png('red'),png('blue')]}];
 assert.equal((await chat()).content,'Moon');const {blocks}=read();
 assert.deepEqual(blocks.filter(b=>b.type==='image').map(b=>b.data),[png('red').data,png('blue').data]);
});
test('text turns stay on print mode',async()=>{const read=acpCapture();rmSync(process.env.TEST_ACP_CAPTURE,{force:true});process.env.TEST_MODE='capture';assert.equal((await chat()).content,'Moon');assert.throws(read);});
test('ACP stops when agy falls back to its full coding agent',async()=>{req.messages[3].images=[png(1)];process.env.TEST_MODE='fallback';await assert.rejects(chat(),/fell back to its full coding agent/);});
test('ACP stops on a non-inert tool call and on a permission request',async()=>{req.messages[3].images=[png(1)];process.env.TEST_MODE='unsafe-tool';await assert.rejects(chat(),/tried to use a tool \(run_command\)/);process.env.TEST_MODE='permission';await assert.rejects(chat(),/session\/request_permission/);});
test('ACP refusal and an agy without image support fail clearly',async()=>{req.messages[3].images=[png(1)];process.env.TEST_MODE='refusal';await assert.rejects(chat(),e=>e.status===422);process.env.TEST_MODE='acp-noimage';await assert.rejects(chat(),/does not accept images/);});
test('ACP abort never returns a successful completion',async()=>{req.messages[3].images=[png(1)];process.env.TEST_MODE='hang';const c=new AbortController();const work=chatAgyCli(profile,req,c.signal,LlmError);setTimeout(()=>c.abort(),300);await assert.rejects(work,e=>e.name==='AbortError');});
test('ACP stop strings end the reply early',async()=>{req.messages[3].images=[png(1)];req.params.stop=['on'];assert.equal((await chat()).content,'Mo');});
