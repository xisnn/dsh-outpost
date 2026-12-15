// Isolated x86_64 instrumentation suite. Install the three matching debug APKs before running.
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {mkdirSync,readFileSync,writeFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import path from 'node:path';
import {port,serve} from '../tests/acceptance/r19-stub-server.mjs';
import {spawn} from 'node:child_process';

const root = fileURLToPath(new URL('../../',import.meta.url));
const artifacts = process.env.R19_ARTIFACTS_DIR || path.join(root,'_test-artifacts/r19-batch-steer-ocr');
const serial = 'emulator-5554', pkg = 'com.dshoutpost.p1.r19';
const binary = path.join(process.env.ANDROID_HOME, 'platform-tools', process.platform === 'win32' ? 'adb.exe' : 'adb');
const args = ['-s',serial];
const adb = (...cmd) => execFileSync(binary,[...args,...cmd],{encoding:'utf8',timeout:15000,windowsHide:true}).trim();
const get = key => adb('shell','settings','get','secure',key);
const restore = (key, value) => adb('shell','settings',...(value === 'null' ? ['delete','secure',key] : ['put','secure',key,value]));
if (adb('shell','getprop','ro.boot.qemu.avd_name') !== 'cindy_EDF194E51D514C72AF6AC09BFD030477' || adb('shell','getprop','ro.product.cpu.abi') !== 'x86_64') throw Error('Unexpected R19 emulator');
for (const name of [pkg,pkg+'.test','com.example.rurea.r19fixture']) if (!adb('shell','pm','path',name).startsWith('package:')) throw Error('Missing '+name);
const apk = process.env.R19_APK_PATH || path.join(root,'rurea-mobile/android/app/build/outputs/apk/debug/app-debug.apk');
const hash = createHash('sha256').update(readFileSync(apk)).digest('hex');
const installed = adb('shell','pm','path',pkg).slice(8);
if (!adb('shell','sha256sum',installed).startsWith(hash)) throw Error('Installed package differs from local build');
const prior = get('enabled_accessibility_services'), enabled = get('accessibility_enabled');
const component = pkg+'/com.dshpocket.agent.OutpostAccessibilityService';
const routes = adb('reverse','--list');
if (routes.includes('tcp:'+port)) throw Error('Fixture loopback port already in use');
mkdirSync(artifacts,{recursive:true});
const batchRequests = [];
const server = serve((goal, reply) => { if (goal === 'R19 batch') batchRequests.push(reply); });
await new Promise((resolve,reject) => {server.once('listening',resolve);server.once('error',reject)});
try {
  adb('reverse','tcp:'+port,'tcp:'+port);
  const services = [...new Set([...prior.split(':').filter(v => v && v!=='null'),component])];
  const withoutR19 = services.filter(v => v !== component);
  restore('enabled_accessibility_services',withoutR19.length ? withoutR19.join(':') : 'null');
  const child = spawn(binary,[...args,'shell','am','instrument','-w','-r','-e','class','com.dshpocket.agent.R19Acceptance',pkg+'.test/androidx.test.runner.AndroidJUnitRunner'],{windowsHide:true, timeout:240000});
  let log = '', granted = false;
  child.stdout.on('data',buf=>{
    log+=buf; process.stdout.write(buf);
    if (!granted && log.includes('INSTRUMENTATION_STATUS_CODE: 1')) {
      granted = true;
      restore('enabled_accessibility_services',services.join(':')); restore('accessibility_enabled','1');
    }
  }); child.stderr.on('data',buf=>{log+=buf});
  await new Promise((resolve,reject) => { child.once('exit',resolve); child.once('error',reject); });
  writeFileSync(path.join(artifacts,'instrumentation.log'),log);
  const required = ['01-batch.json','01-batch.png','02-payment.json','03-blocked.json','04-steer.json','05-ocr.json',
    '05-canvas.png','06-stop.json','07-dialogue.json','07-steer-queue.png','08-stop-ui.png'];
  const produced = adb('shell','run-as',pkg,'ls','files/r19-evidence').split(/\s+/);
  const files = produced.filter(f => required.includes(f) || f === '09-ui-error.png');
  for (const file of files) { const bytes = execFileSync(binary,[...args,'exec-out','run-as',pkg,'cat','files/r19-evidence/'+file],{maxBuffer:16*1024*1024,windowsHide:true}); writeFileSync(path.join(artifacts,file),bytes); }
  if (!log.includes('OK (1 test)')) throw Error('R19 instrumentation failed');
  if (required.some(f => !files.includes(f))) throw Error('Missing evidence from current run');
  if (batchRequests.join(',') !== 'phone_screen,phone_do_steps,text') throw Error('Unexpected batch model requests: '+batchRequests);
  writeFileSync(path.join(artifacts,'01-model-requests.json'),JSON.stringify({replies:batchRequests,apkSha256:hash,serial}));
  console.log('R19 acceptance passed. APK SHA-256 '+hash);
} finally {
  restore('enabled_accessibility_services',prior); restore('accessibility_enabled',enabled);
  adb('reverse','--remove','tcp:'+port); server.closeAllConnections(); server.close();
}
