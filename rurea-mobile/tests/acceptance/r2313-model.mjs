import http from 'node:http';

const evidence = [];
const marker = 'R2313';
const startMs = Date.now() + 3600000;
const event = {title: marker + ' Approved', location: 'Room 13', startMs, endMs: startMs + 1800000};
const list = ['phone_calendar_list', {}];
const find = ['phone_gallery_list', {album: process.env.R2313_ALBUM || 'Download'}];
const photoName = process.env.R2313_PHOTO_NAME;
if (!photoName) throw Error('Set R2313_PHOTO_NAME to the imported test image name');
http.createServer(async (req, res) => {
  if (req.url === '/evidence') return res.end(JSON.stringify(evidence));
  if (req.method !== 'POST' || !req.url.endsWith('/chat/completions')) return res.writeHead(404).end();
  try {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const {messages, stream} = JSON.parse(Buffer.concat(chunks));
    const turn = messages.slice(messages.findLastIndex(m => m.role === 'user'));
    const scenario = JSON.stringify(turn[0].content).match(/R2313 (Missing|Reject|Allow|Check|Contacts|Empty|Gallery|Copy|Soul)/i)?.[1].toLowerCase();
    const receipts = turn.filter(m => m.role === 'tool').map(m => m.content);
    let photoId;
    if (['copy', 'soul'].includes(scenario) && receipts.length) {
      photoId = JSON.parse(receipts[0]).photos.find(photo => photo.name === photoName)?.imageId;
      if (!Number.isSafeInteger(photoId)) throw Error('Fixture photo missing from gallery');
    }
    const plans = {
      missing: [list], reject: [['phone_calendar_create', event]], allow: [['phone_calendar_create', event]], check: [list],
      contacts: [['phone_contacts_search', {keyword: marker}]], empty: [['phone_contacts_search', {keyword: '  '}]],
      gallery: [find], copy: [find, ['phone_gallery_copy_to_workspace', {imageId: photoId, path: 'photos/r2313.png'}]],
      soul: [find, ['phone_gallery_copy_to_workspace', {imageId: photoId, path: 'SOUL.md'}]],
    };
    const call = plans[scenario]?.[receipts.length];
    evidence.push({scenario, receipts, call, at: Date.now()});
    const delta = call ? {tool_calls: [{index: 0, id: 'call-' + scenario + receipts.length, type: 'function',
      function: {name: call[0], arguments: JSON.stringify(call[1])}}]} : {content: receipts.join('\n') || '请输入 R2313 场景名称'};
    const finish_reason = call ? 'tool_calls' : 'stop';
    res.writeHead(200, {'content-type': stream ? 'text/event-stream' : 'application/json'});
    res.end(stream ? 'data: ' + JSON.stringify({choices: [{index: 0, delta, finish_reason}]}) + '\n\ndata: [DONE]\n\n'
      : JSON.stringify({choices: [{message: {role: 'assistant', ...delta}, finish_reason}]}));
  } catch (error) { res.writeHead(400).end(error.message); }
}).listen(29313, '127.0.0.1');
