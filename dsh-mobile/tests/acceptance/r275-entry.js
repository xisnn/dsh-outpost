import 'react-native-gesture-handler';
import React,{useEffect,useState} from 'react';
import {AppRegistry} from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import '../../src/setup';
import RureaApp from '../../src/rurea/RureaApp';
import {agentClient as c} from '../../src/core/agent';
import {setBrand} from '../../src/core/brand';
import {rureaR21} from '../../src/core/rureaR21';
import {sandboxClient} from '../../src/core/sandbox';

const base='http://127.0.0.1:29375';const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms));
const record=(name,data)=>fetch(base+'/receipt',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({name,data})});
const count=async()=>Number(await(await fetch(base+'/count')).text());
const check=(v,msg)=>{if(!v) throw Error(msg);};
async function waitTurn(approve=[]) {
  const until=Date.now()+95000;let decided='';
  while(Date.now()<until){const s=await c.snapshot();if(s.phase==='completed')return s;
    if(s.phase==='failed'||s.phase==='interrupted') throw Error(s.phase+': '+(s.error??s.reason));
    const a=s.pendingApproval;if(a&&a.digest!==decided){check(approve.includes(a.toolName),'unexpected approval '+a.toolName);decided=a.digest;await c.decide(a.callId,a.digest,true,s);}
    await sleep(180);
  } throw Error('turn timeout');
}
async function turn(id,goal,allow){const s=await c.startInThread(id,goal,[]);check(s.ok!==false,s.code);return waitTurn(allow);}
async function run(stage){
  if(stage==='setup'){
    await rureaR21.confirmOverlayDataNotice();
    await c.saveModelSettings('OPENAI_COMPAT',base+'/v1','buddy-test','local-fixture');
    await c.setApprovalMode('strict'); const existing=(await c.sessions()).sessions;
    const ordinary=existing.find(row=>!row.buddyId).id;
    const a=existing.find(row=>row.buddyId && row.title==='青岚')?.id ?? (await c.buddy(ordinary,'create',{name:'青岚',avatar:'leaf'})).activeSessionId;
    const b=existing.find(row=>row.buddyId && row.title==='晚星')?.id ?? (await c.buddy(a,'create',{name:'晚星',avatar:'moon'})).activeSessionId;
    await c.switchSession(b);
    await c.buddy(a,'savePersona',{enabled:true,text:'青岚口吻，温润简短。'}); await c.buddy(b,'savePersona',{enabled:true,text:'晚星口吻，直接回答。'});
    await c.buddy(a,'edit',{name:'青岚',avatar:'flower'});
    await c.buddy(b,'card',{title:'山间笔记',body:'松塔私记仅归晚星。',pin:''});
    await c.buddy(a,'card',{title:'午后路线',body:'玉兰桥东端的花树下集合。',pin:'沿河优先'});
    await c.writeWorkspaceFile('同名.md','晚星私仓');await c.switchSession(a);await c.writeWorkspaceFile('同名.md','青岚私仓');
    await AsyncStorage.setItem('r275-ids',JSON.stringify({a,b,ordinary}));await record('owners',{a,b,ordinary});return;
  }
  const {a,b,ordinary}=JSON.parse(await AsyncStorage.getItem('r275-ids')); const act=(op,input)=>c.buddy(a,op,input);
  if(stage==='memory'){
    await c.switchSession(a);const before=await act('state');const other=await c.buddy(b,'state');const persona=await act('persona');
    await turn(a,'我喜欢喝茶。');await turn(a,'我喜欢喝茶。');await turn(a,'我现在喜欢喝咖啡。');await turn(a,'集合地点改为南门。');
    await turn(a,'口令提示。');await turn(a,'午后路线怎么走？');await turn(a,'午后路线附近有花吗？');await turn(a,'验证人格文件边界');
    await c.switchSession(b);await turn(b,'山间笔记里有什么？');await c.switchSession(a);
    const dream=await act('dream');check(dream.canUndo && dream.summary.includes('饮品') && dream.summary.includes('重复 1'),'dream delta '+dream.summary);
    check(JSON.stringify(dream.cards).includes('咖啡')&&!JSON.stringify(dream.cards).includes('墨色锦盒'),'safe current facts');
    check(JSON.stringify((await c.buddy(b,'state')).cards)===JSON.stringify(other.cards),'B changed');
    check(JSON.stringify((await act('persona')).text)===JSON.stringify(persona.text),'persona changed');
    const undo=await act('undo');check(JSON.stringify(undo.cards)===JSON.stringify(before.cards),'undo mismatch');
    await record('memory',{before:before.cards,after:dream.cards,summary:dream.summary,undo:undo.cards,foreignUnchanged:true,personaUnchanged:true});return;
  }
  if(stage==='confirm'){
    const before=await act('state');const foreign=await c.buddy(b,'state');const pb=await c.buddy(b,'persona');
    check((await act('persona')).text.includes('青岚口吻') && pb.text.includes('晚星口吻'),'cold persona');
    await c.switchSession(a);await turn(a,'午后路线现在去还来得及吗？');
    check(!(await c.searchChat('山间笔记里有什么')).length,'A search scope');await turn(a,'验证人格文件边界');
    await turn(a,'项目负责人改为小岚。');const tidy=await act('dream');check(tidy.canUndo && JSON.stringify(tidy.cards).includes('小岚'),'cold dream');
    check(JSON.stringify((await act('undo')).cards)===JSON.stringify(before.cards),'cold undo');
    await c.switchSession(b);check((await c.searchChat('山间笔记里有什么')).length>0,'B positive search');
    check(!(await c.searchChat('项目负责人改为小岚')).length,'B search scope');check(JSON.stringify((await c.buddy(b,'state')).cards)===JSON.stringify(foreign.cards),'B update');
    await c.switchSession(ordinary);check(!(await c.searchChat('山间笔记里有什么')).length && !(await c.searchChat('项目负责人改为小岚')).length,'ordinary search');
    await c.switchSession(a);await act('configure',{global:false,enabled:false});await record('cold-isolation',{searchScopes:3,profiles:2,summary:tidy.summary,restored:true});return;
  }
  if(stage==='refresh'){await c.switchSession(a);return;}
  if(stage==='idle'){await act('configure',{dream:true}); await record('idle-enabled',{a});return;}
  if(stage==='heart'||stage==='heart-tools'){
    await c.switchSession(a);const before=await count();let r;
    if(stage==='heart'){
      const skip=async(expected,roll)=>{const prior=await count();const answer=await act('beat',{roll});const after=await count();check(answer.result===expected && prior===after && answer.requests===0,expected+' skip');await record('skip',{branch:expected,before:prior,after,requests:answer.requests});};
      await skip('disabled','low');
      await act('configure',{global:true,enabled:true,near:10,far:10,interval:1440,cooldown:0,bonus:0});
      await skip('miss','high');
      await c.quietHours({enabled:true,start:'01:00',end:'01:00'});await skip('quiet','low');await c.quietHours({enabled:false,start:'23:00',end:'07:00'});
      check(await count()===before,'skip network'); await turn(a,'午后路线下一次几点去？'); const start=await count();
      r=await act('beat',{roll:'low'});check(r.result==='sent' && await count()===start+1,'hit did not send '+JSON.stringify(r));
      check(r.notified===true,'notification missing');await act('configure',{cooldown:720});await skip('cooldown','low');
      check((await c.thread()).some(m=>m.runId?.startsWith('heart-')),'mainline delivery'); await c.switchSession(b);check(!(await c.thread()).some(m=>m.runId?.startsWith('heart-')),'foreign heartbeat');await c.switchSession(a);
    }else{await act('configure',{cooldown:0});r=await act('beat',{roll:'low'});check(r.result==='no_safe_text' && await count()===before+1,'unexpected tool execution');}
    await record(stage,r);return;
  }
  if(stage==='delegate'){
    await c.switchSession(a);const {child}=await act('dispatch',{goal:'请整理工作清单。'}); await AsyncStorage.setItem('r275-child',child);
    for(let i=0;i<150;i++){if((await c.sessions()).sessions.find(s=>s.id===child)?.runPhase==='waiting_user')break;await sleep(160);}
    check((await c.sessions()).activeSessionId===a,'dispatch switched main');await turn(a,'我在主线继续聊天。');
    const state=await c.sessions();check(state.sessions.find(s=>s.id===child)?.runPhase==='waiting_user','missing help card');await record('parallel',{child,main:a,childPhase:'waiting_user',mainPhase:'completed'});return;
  }
  if(stage==='finish-child'){
    const child=await AsyncStorage.getItem('r275-child');await c.switchSession(child);await waitTurn(['workspace_write']);await c.switchSession(a);
    const reply=(await c.thread()).find(m=>m.childId===child);check(reply?.deliverables?.length && reply.text.includes('南门'),'main receipt');
    await c.switchSession(b);check(!(await c.thread()).some(m=>m.childId===child),'cross-thread receipt');await c.switchSession(a);await record('returned',reply);return;
  }
  if(stage==='mount'){await c.switchSession(a);await turn(a,'检查授权目录',['directory_write','directory_read']);await record('mount',await act('state'));return;}
  if(stage==='sandbox-import'){const manifest=await(await fetch(base+'/manifest')).json();const result=await sandboxClient.importPack(JSON.stringify(manifest));check(result.installed,'pack import');await record('sandbox-import',result);return;}
  if(stage==='sandbox'){await c.switchSession(a);await turn(a,'检查私仓挂载',['sandbox_exec']);
    check((await c.readWorkspaceFile('挂载结果.txt')).content.trim()==='私仓验证','missing sandbox file');
    await c.switchSession(b);let foreign=false;try{await c.readWorkspaceFile('挂载结果.txt');foreign=true;}catch{}check(!foreign,'sandbox cross-owner');
    await c.switchSession(a);await record('sandbox',{outputs:(await c.scopedOutputs(a)).map(r=>r.name),foreign});return;}
  if(stage==='idle-check'){const state=await act('state');check(state.canUndo && JSON.stringify(state.cards).includes('咖啡'),'idle missing');await record('idle-done',{summary:state.summary,cards:state.cards});await act('configure',{dream:false});return;}
  if(stage==='verify-files' || stage==='remove'){
    await c.switchSession(b);check((await c.readWorkspaceFile('同名.md')).content==='晚星私仓','B contents');
    await c.switchSession(a);check((await c.readWorkspaceFile('同名.md')).content==='青岚私仓','A contents');
    if(stage==='verify-files'){await record('private-files',{a:await c.scopedOutputs(a),b:await c.scopedOutputs(b)});return;}
    const keep=await act('delete',{keep:true});check(!keep.sessions.some(s=>s.buddyId===a),'keep left main');
    const purge=await c.buddy(b,'delete',{keep:false});check(purge.sessions.every(s=>!s.buddyId),'zero buddy');
  }
  if(stage==='zero' || stage==='remove'){
    check((await c.sessions()).sessions.every(s=>!s.buddyId),'not zero');
    const outputs=await c.scopedOutputs('public');check(outputs.filter(x=>x.name==='同名.md').length===1 && outputs.some(x=>x.name==='交接清单.md'),'public output mismatch');
    await c.switchSession(ordinary);await turn(ordinary,'回到普通对话。');await record('zero',{active:(await c.sessions()).activeSessionId,public:outputs.map(x=>x.name)});return;
  }
  if(stage==='alternate'||stage==='original')await setBrand(stage==='alternate'?'hotaru':'rurea');
}
function Acceptance(){const [ready,setReady]=useState(false);
  useEffect(()=>{let live=true;let last='';(async()=>{while(live){let stage;try {stage=await(await fetch(base+'/stage')).text();
    if(stage!==last){last=stage;const op=stage.split('/')[0];if(op!=='ui' && !await AsyncStorage.getItem('r275-done-'+stage)){await run(op);await AsyncStorage.setItem('r275-done-'+stage,'1');}await record('ready',{stage});}}
    catch(e){await record('failure',{stage,message:String(e)}).catch(()=>{});}finally{if(live)setReady(true);}await sleep(1700);}})();return()=>{live=false;};},[]);
  return ready?<RureaApp/>:null;
}
AppRegistry.registerComponent('DshPocket',()=>Acceptance);
