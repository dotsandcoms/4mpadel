import test,{before,after}from'node:test';
import assert from'node:assert/strict';
import fs from'node:fs';
import os from'node:os';
import path from'node:path';
import{build}from'esbuild';
import puppeteer from'puppeteer';
const root=process.cwd(),directory=fs.mkdtempSync(path.join(os.tmpdir(),'4m-event-auth-lifecycle-')),output=path.join(directory,'fixture.js');
let browser;
const mock=`
let account={id:'admin',email:'admin@example.test'};let callback;
window.__calls=[];window.__factorCalls=0;
if (!crypto.randomUUID) Object.defineProperty(crypto,'randomUUID',{value:()=> '00000000-0000-4000-8000-000000000001'});
window.__authChanged=()=>callback('TOKEN_REFRESHED',{user:account});
window.__switchAccount=()=>{account={id:'other',email:'other@example.test'};callback('SIGNED_IN',{user:account});};
window.__releaseReads=[];
const result=data=>({data,error:null});
export const supabase={
 async rpc(name,args){
  const action=name==='messaging_api'?args.p_action:name;
  const data=name==='messaging_api'?args.p_data:args;
  window.__calls.push({action,data});
  if(action==='status')return result({enabled:true,rulesAccepted:true,interactive:true,supportAllowed:true,groupsEnabled:true});
  if(action==='messaging_event_directory_preview')return result(data.p_email==='org@example.test'?[{id:'100',title:'First event',organisation:'Organisation A'}]:[]);
  if(action==='messaging_event_directory')return result([{id:'100',title:'First event'},{id:'200',title:'Second event'}]);
  if(action==='open_event')return result([{id:data.eventId+'-announcements',kind:'event_announcements',canSend:true,manager:!window.__onlyParticipant},{id:data.eventId+'-discussion',kind:'event_discussion',canSend:true,manager:!window.__onlyParticipant}]);
  if(action==='messaging_event_analytics')return args.p_event===window.__deniedEvent?{error:{code:'42501',message:'Event messaging access denied.'}}:result({event:{id:args.p_event,title:args.p_event===100?'First event':'Second event'},summary:{}});
  if(action==='read'){const page={messages:[{id:'message-'+data.conversationId,seq:1,body:'Messages for '+data.conversationId}],next:null};if(window.__delayReads)return new Promise(resolve=>window.__releaseReads.push(()=>resolve(result(page))));return result(page);}
  if(action==='support_reports')return result([]);
  if(action==='audience')return result({allCount:1,selectedCount:1,divisions:[]});
  return result({});
 },
 auth:{onAuthStateChange(fn){callback=fn;queueMicrotask(()=>fn('INITIAL_SESSION',{user:account}));return {data:{subscription:{unsubscribe(){}}}};},
 getSession:async()=>result({session:{user:account,access_token:'fictional-token'}}),
 mfa:{getAuthenticatorAssuranceLevel:async()=>{window.__factorCalls++;return result({currentLevel:'aal1'});},
 listFactors:async()=>{window.__factorCalls++;return result({totp:[]});}}},
 realtime:{setAuth:async()=>{}},channel(){const channel={on(){return channel},subscribe(){return channel}};return channel},removeChannel:async()=>{}
};`;
const workspace=`import React from 'react';export default function Workspace({events,onSelect,page,onKind,body,onBody,onPublish,audience,audienceLoading,review}){return <div aria-label="Event workspace">{events.map(event=><button key={event.id} onClick={()=>onSelect(event.id)}>{'Open '+event.title}</button>)}<button onClick={()=>onKind('event_discussion')}>Show discussion</button><input aria-label="Announcement" value={body} onChange={event=>onBody(event.target.value)}/><button disabled={!audience||audienceLoading} onClick={onPublish}>{review?'Publish announcement':'Review message'}</button><div data-testid="event-messages">{page?.messages?.map(message=><p key={message.id}>{message.body}</p>)}</div></div>}`;
before(async()=>{
 await build({stdin:{contents:`import React from'react';import{createRoot}from'react-dom/client';import Screen from './src/components/admin/EventMessaging.jsx';import Preview from './src/components/admin/EventMessagingPreview.jsx';const root=document.getElementById('root');createRoot(root).render(root.dataset.preview ? <Preview email={root.dataset.preview}/> : <Screen/>);`,resolveDir:root,loader:'jsx'},outfile:output,bundle:true,format:'iife',platform:'browser',define:{'process.env.NODE_ENV':'"test"'},plugins:[{name:'verified-event-fixture',setup(b){b.onResolve({filter:/supabaseClient$/},()=>({path:'supabase',namespace:'mock'}));b.onResolve({filter:/^\.\/EventMessagingWorkspace$/},()=>({path:'workspace',namespace:'mock'}));b.onResolve({filter:/^\.\/PlayerMessaging$/},()=>({path:'players',namespace:'mock'}));b.onLoad({filter:/.*/,namespace:'mock'},args=>({contents:args.path==='supabase'?mock:args.path==='workspace'?workspace:'import React from "react"; export default function Component(){return <div aria-label="Player workspace" />}',loader:'jsx',resolveDir:root}));}}]});
 browser=await puppeteer.launch({headless:true,args:['--no-sandbox']});
});
after(async()=>{await browser?.close();fs.rmSync(directory,{recursive:true,force:true});});
async function open(){const page=await browser.newPage();await page.setContent('<div id="root"></div>');await page.addScriptTag({path:output});await page.waitForFunction(()=>[...document.querySelectorAll('button')].some(b=>b.textContent==='Open First event'));return page;}
async function click(page,label){await page.evaluate(label=>[...document.querySelectorAll('button')].find(b=>b.textContent.trim()===label).click(),label);}
async function messages(page,text){try{await page.waitForFunction(text=>document.querySelector('[data-testid="event-messages"]')?.textContent.includes(text),{timeout:2000},text);}catch{throw new Error('Event failed to open: '+await page.$eval('body',node=>node.textContent));}}
test('an account without an authenticator can open announcements and event discussion',async()=>{
 const page=await open();try{
  const checks=await page.evaluate(()=>window.__factorCalls);
  await click(page,'Open First event');await messages(page,'100-announcements');
  assert.doesNotMatch(await page.$eval('body',node=>node.textContent),/Checking authenticator|Verify with your authenticator/);
  assert.equal(await page.evaluate(()=>window.__factorCalls),checks);
  await click(page,'Open Second event');await messages(page,'200-announcements');
  assert.doesNotMatch(await page.$eval('[data-testid="event-messages"]',node=>node.textContent),/100-announcements/);
  await click(page,'Show discussion');await messages(page,'200-discussion');
 }finally{await page.close();}
});
test('Admin does not read a foreign event after its manager grant is revoked',async()=>{
 const page=await open();try{
  await click(page,'Open First event');await messages(page,'100-announcements');
  await page.waitForFunction(()=>window.__calls.some(call=>call.action==='audience'&&call.data.conversationId==='100-announcements'));
  await page.evaluate(()=>{window.__deniedEvent=100;window.__calls=[];});await click(page,'Refresh');
  await page.waitForFunction(()=>document.querySelector('[role="alert"]')?.textContent.includes('Event messaging access denied.'));
  assert.doesNotMatch(await page.$eval('[data-testid="event-messages"]',node=>node.textContent),/100-announcements/);
  assert.deepEqual(await page.evaluate(()=>window.__calls.map(call=>call.action)),['messaging_event_analytics']);
 }finally{await page.close();}
});
test('a participant response cannot replace a manager conversation',async()=>{
 const page=await open();try{
  await page.evaluate(()=>{window.__onlyParticipant=true;});await click(page,'Open First event');
  await page.waitForFunction(()=>document.querySelector('[role="alert"]')?.textContent.includes('Event messaging access denied.'));
  assert.equal(await page.evaluate(()=>window.__calls.some(call=>call.action==='read')),false);
 }finally{await page.close();}
});
test('an account without an authenticator can publish an event announcement',async()=>{
 const page=await open();try{
  await click(page,'Open First event');await messages(page,'100-announcements');
  await page.type('[aria-label="Announcement"]','Check-in opens at 08:00');
  await page.waitForFunction(()=>[...document.querySelectorAll('button')].some(button=>button.textContent==='Review message'&&!button.disabled));
  await click(page,'Review message');
  await page.waitForFunction(()=>[...document.querySelectorAll('button')].some(button=>button.textContent==='Publish announcement'));
  await click(page,'Publish announcement');
  await page.waitForFunction(()=>document.body.textContent.includes('Announcement published.'));
  const sent=await page.evaluate(()=>window.__calls.filter(call=>call.action==='send').map(({data})=>[data.conversationId,data.body]));
  assert.deepEqual(sent,[['100-announcements','Check-in opens at 08:00']]);
 }finally{await page.close();}
});
test('an earlier event response cannot overwrite the latest selected event',async()=>{
 const page=await open();try{
  await page.evaluate(()=>{window.__delayReads=true;});await click(page,'Open First event');await page.waitForFunction(()=>window.__releaseReads.length===1);
  await page.evaluate(()=>{window.__delayReads=false;});await click(page,'Open Second event');await messages(page,'200-announcements');
  await page.evaluate(()=>window.__releaseReads[0]());await messages(page,'200-announcements');
  assert.doesNotMatch(await page.$eval('[data-testid="event-messages"]',node=>node.textContent),/100-announcements/);
 }finally{await page.close();}
});
test('opening Player messages does not call the authenticator',async()=>{
 const page=await open();try{
  await click(page,'Open First event');await messages(page,'100-announcements');
  assert.equal(await page.evaluate(()=>window.__factorCalls),0);
  await click(page,'Player messages');
  await page.waitForFunction(()=>document.querySelector('[aria-label="Player workspace"]'));
  assert.doesNotMatch(await page.$eval('body',node=>node.textContent),/Checking authenticator|Verify with your authenticator/);
  await click(page,'Event messages');
  await messages(page,'100-announcements');
  assert.equal(await page.$('[role="alert"]'),null);
 }finally{await page.close();}
});
test('returning from another app restores the selected event after rechecking authentication',async()=>{
 const page=await open();try{
  await click(page,'Open First event');await messages(page,'100-announcements');
  await page.evaluate(()=>{Object.defineProperty(document,'hidden',{configurable:true,value:true});document.dispatchEvent(new Event('visibilitychange'));});
  await page.waitForFunction(()=>!document.querySelector('[data-testid="event-messages"]'));
  await page.evaluate(()=>{Object.defineProperty(document,'hidden',{configurable:true,value:false});document.dispatchEvent(new Event('visibilitychange'));});
  await messages(page,'100-announcements');
  assert.doesNotMatch(await page.$eval('body',node=>node.textContent),/Checking authenticator|Verify with your authenticator/);
 }finally{await page.close();}
});

test('testing mode uses only the scoped preview directory and opens no conversation',async()=>{
 const page=await browser.newPage();try{
  await page.setContent('<div id="root" data-preview="org@example.test"></div>');
  await page.addScriptTag({path:output});
  await page.click('.em-picker-trigger');
  await page.waitForFunction(()=>document.querySelector('[role="dialog"]')?.textContent.includes('First event'));
  assert.doesNotMatch(await page.$eval('[role="dialog"]',node=>node.textContent),/Second event|All organisations/);
  await page.click('[data-event-option="0"]');
  assert.match(await page.$eval('.em-picker-trigger',node=>node.textContent),/First event/);
  assert.deepEqual(await page.evaluate(()=>window.__calls.map(({action,data})=>[action,data.p_email])),[['messaging_event_directory_preview','org@example.test']]);
 }finally{await page.close();}
});

test('reported message evidence loads directly for authorised support',async()=>{
 const page=await open();try{
  await click(page,'Review reported evidence');
  await page.waitForFunction(()=>window.__calls.some(call=>call.action==='support_reports'));
  assert.equal(await page.evaluate(()=>window.__factorCalls),0);
  assert.doesNotMatch(await page.$eval('body',node=>node.textContent),/Verify with your authenticator/);
 }finally{await page.close();}
});

test('switching accounts clears the previous event and ignores a delayed conversation response',async()=>{
 const page=await open();try{
  await page.evaluate(()=>{window.__delayReads=true;});
  await click(page,'Open First event');
  await page.waitForFunction(()=>window.__releaseReads.length===1);
  await page.evaluate(()=>window.__switchAccount());
  await page.waitForFunction(()=>[...document.querySelectorAll('button')].some(button=>button.textContent==='Open Second event'));
  await page.evaluate(()=>{window.__delayReads=false;window.__releaseReads[0]();});
  await click(page,'Open Second event');await messages(page,'200-announcements');
  assert.doesNotMatch(await page.$eval('[data-testid="event-messages"]',node=>node.textContent),/100-announcements/);
 }finally{await page.close();}
});
