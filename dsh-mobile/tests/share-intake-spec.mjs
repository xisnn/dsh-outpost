import test from 'node:test';
import assert from 'node:assert/strict';
import {loadSource} from './support/component-harness.mjs';
const id='11111111-1111-4111-8111-111111111111';
const file={kind:'file',uri:'file:///private/shared.txt',name:'shared.txt',size:4,mime:'text/plain'};
const message=(key=id,text='shared')=>({id:key,text,files:[file],textFile:{...file,name:'分享文字.txt'},receivedAt:1,skipped:[]});
test('native envelopes reject malformed/oversized data and require a complete text fallback',()=>{
 const {parseSharedMessages}=loadSource('core/shareIntake.ts',{'react-native':{Platform:{OS:'android'},NativeModules:{}}});
 assert.equal(parseSharedMessages(JSON.stringify([message()]))[0].text,'shared');
 for(const value of [[{...message(),textFile:undefined}],[{...message(),files:[{...file,uri:'content://external/file'}]}],[{...message(),files:[{...file,size:51*1024*1024}]}],Array(9).fill(message()),[{...message(),id:'../private'}]])assert.throws(()=>parseSharedMessages(JSON.stringify(value)));
});
