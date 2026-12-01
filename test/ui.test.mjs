import {test} from 'node:test';
import assert from 'node:assert/strict';
import client from '../client/index.js';
import {register} from '../server/index.js';
const esc=s=>String(s).replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;');
test('Antigravity status shows the CLI message without login, token or quota claims',async()=>{
 const el={innerHTML:'',querySelectorAll:()=>[],querySelector:()=>null};
 client.init({CoreAPI:{escapeHtml:esc},ui:{addSettingsSection:fn=>fn(el)},settings:{get:()=>undefined},server:{call:async()=>({antigravity:{installed:true,version:'1.5.3',loggedIn:null,authState:'unknown',message:'<checked by the CLI>'}})}});
 await new Promise(resolve=>setImmediate(resolve));
 assert.match(el.innerHTML,/Antigravity CLI:<\/strong> Installed \(v1\.5\.3\) · &lt;checked by the CLI&gt;/);
 assert.doesNotMatch(el.innerHTML,/oauth-agy-mode|Direct CloudCode|Gemini 4 Argon/);
});
test('all subscription kinds, capabilities and profile-independent defaults remain registered',()=>{
 const adapters=[];register({get:()=>{}},{llm:{kit:{LlmError:Error},registerAdapter:a=>adapters.push(a)},hooks:{add:()=>{}}});
 assert.deepEqual(adapters.map(a=>a.kind),['claude-subscription','codex-subscription','antigravity-subscription']);
 for(const a of adapters){assert.equal(a.capabilities.streaming,true);assert.equal(a.capabilities.vision,true);assert.equal(a.capabilities.reasoning,true);assert.equal(a.requiresBaseUrl,false);assert.equal(typeof a.chat,'function');assert.equal(typeof a.chatStream,'function');}
});
test('client binds model context before exposing the settings section',async()=>{
 const steps=[];const el={innerHTML:'',querySelectorAll:()=>[],querySelector:()=>null};
 await client.init({CoreAPI:{escapeHtml:esc},ui:{addSettingsSection:fn=>{steps.push('section');fn(el);}},settings:{get:()=>undefined},server:{call:async(route)=>{steps.push(route);return {};}}});
 assert.equal(steps[0],'/model-context');assert.equal(steps[1],'section');
});
