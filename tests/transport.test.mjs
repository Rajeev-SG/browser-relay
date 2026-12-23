import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import net from 'node:net';
import {createTransport} from '../server/sdk.js';

for (const [remote,oneShot] of [[false,false],[false,true],[true,false]]) {
  for (const mode of ['abort','timeout','hub-timeout']) {
    test(`${remote?'remote':oneShot?'one-shot local':'local'} transport ${mode} cancels the exact task and retains progress`,async t=>{
      let started, sent, cancelled;
      const start=new Promise(r=>started=r);
      const server=createServer(async(req,res)=>{
        let raw='';for await(const chunk of req)raw+=chunk;
        const parsed=raw?JSON.parse(raw):{};
        const path=remote?parsed.path:req.url, body=remote?parsed.body:parsed;
        res.setHeader('Content-Type','application/json');
        if(path==='/api/actions') {
          sent=body;started();
          if(mode==='hub-timeout') {res.writeHead(504);res.end(JSON.stringify({ok:false,code:'remote_request_timeout',retryable:true,message:'RPC timeout'}));}
        } else if(path.endsWith('/cancel')) {
          cancelled={path,body};
          res.end(JSON.stringify({ok:true,task:{id:body.taskId||sent.taskId,status:'cancelled',completedActions:1,results:[{clicked:true}]}}));
        } else res.end(JSON.stringify({ok:true}));
      });
      await new Promise(r=>server.listen(0,'127.0.0.1',r));
      t.after(()=>{server.closeAllConnections();server.close();});
      const url=`http://127.0.0.1:${server.address().port}`;
      const request=createTransport({url,remoteHost:url,remoteDeviceId:remote?'br-abcdefghijklmnopqrstuvwx':'',oneShot});
      const controller=new AbortController();
      const result=request('POST','/api/actions',{sessionId:'owner',actions:[{type:'key',key:'Enter'}]},{signal:controller.signal,timeoutMs:mode==='timeout'?100:2000}).catch(e=>e);
      await start;if(mode==='abort')controller.abort();
      const error=await result;
      assert.equal(error.code,mode==='abort'?'request_cancelled':mode==='timeout'?'request_timeout':'remote_request_timeout');
      assert.equal(error.payload.retryable,false);
      assert.match(error.payload.taskId,/^job_/);
      assert.equal(error.payload.task.completedActions,1);
      assert.equal(cancelled.path,`/api/tasks/${sent.taskId}/cancel`);
      assert.equal(cancelled.body.sessionId,'owner');
    });
  }
}

for (const oneShot of [false,true]) test(`local http transport keeps fetch-shaped errors for an unreachable relay (oneShot ${oneShot})`,async()=>{
  const probe=createServer();
  await new Promise(r=>probe.listen(0,'127.0.0.1',r));
  const {port}=probe.address();
  await new Promise(r=>probe.close(r));
  const error=await createTransport({url:`http://127.0.0.1:${port}`,remoteDeviceId:'',oneShot})('GET','/api/debug').catch(e=>e);
  assert.equal(error.code,'transport_error');
  assert.equal(error.message,'fetch failed');
  assert.equal(error.payload.retryable,true);
});

for (const oneShot of [false,true]) test(`local http transport surfaces JSON error bodies, bad JSON and request bodies (oneShot ${oneShot})`,async t=>{
  const seen=[];
  const server=createServer(async(req,res)=>{
    let raw='';for await(const chunk of req)raw+=chunk;
    seen.push({method:req.method,url:req.url,type:req.headers['content-type'],raw});
    if(req.url==='/api/bad'){res.writeHead(200,{'Content-Type':'application/json'});return res.end('not json');}
    if(req.url==='/api/denied'){res.writeHead(403,{'Content-Type':'application/json'});return res.end(JSON.stringify({ok:false,code:'origin_denied',message:'nope'}));}
    res.writeHead(200,{'Content-Type':'application/json'});res.end(JSON.stringify({ok:true,echo:raw?JSON.parse(raw):null}));
  });
  await new Promise(r=>server.listen(0,'127.0.0.1',r));
  t.after(()=>{server.closeAllConnections();server.close();});
  const request=createTransport({url:`http://127.0.0.1:${server.address().port}/`,remoteDeviceId:'',oneShot});
  const echoed=(await request('POST','/api/read',{tabId:7,text:'é✓'})).echo;
  assert.equal(echoed.tabId,7);
  assert.equal(echoed.text,'é✓');
  assert.equal(seen[0].type,'application/json');
  assert.equal((await request('GET','/api/tabs?x=1')).echo,null);
  assert.equal(seen[1].url,'/api/tabs?x=1');
  const denied=await request('POST','/api/denied',{}).catch(e=>e);
  assert.equal(denied.code,'origin_denied');
  const bad=await request('GET','/api/bad').catch(e=>e);
  assert.equal(bad.code,'transport_error');
});

test('one-shot transport reads any reply framing the same way, and never half a reply',async t=>{
  let reply, asked='';
  const server=net.createServer(socket=>{asked='';socket.on('error',()=>{});socket.on('data',async chunk=>{
    asked+=chunk;if(!asked.includes('\r\n\r\n'))return;
    for(const part of reply){socket.write(part);await new Promise(r=>setTimeout(r,3));}
    socket.end();
  });});
  await new Promise(r=>server.listen(0,'127.0.0.1',r));t.after(()=>server.close());
  const {port}=server.address(), ask=(options={})=>createTransport({url:`http://127.0.0.1:${port}`,remoteDeviceId:'',oneShot:true})('GET','/api/tabs?q=a%20b',undefined,options).catch(e=>e);
  const json=JSON.stringify({ok:true,text:'é✓'.repeat(50)}), bytes=Buffer.from(json), length=`Content-Length: ${bytes.length}`;
  // Split in the middle of the headers, of the blank line and of a character.
  for(const cut of [5,40,60,75,bytes.length+20]){
    const whole=Buffer.concat([Buffer.from(`HTTP/1.1 200 OK\r\ncontent-type: application/json\r\n${length}\r\n\r\n`),bytes]);
    reply=[whole.subarray(0,cut),whole.subarray(cut)];
    assert.equal((await ask()).text,'é✓'.repeat(50),`cut at ${cut}`);
  }
  assert.match(asked,/^GET \/api\/tabs\?q=a%20b HTTP\/1\.0\r\nHost: 127\.0\.0\.1:\d+\r\n/);
  assert.doesNotMatch(asked,/Origin|Transfer-Encoding/i);
  reply=['HTTP/1.0 200 OK\r\n\r\n',bytes]; // no length: ends with the connection
  assert.equal((await ask()).ok,true);
  for(const bad of [
    [`HTTP/1.1 200 OK\r\nContent-Length: ${bytes.length+9}\r\n\r\n`,bytes], // cut short
    ['HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\n2\r\n{}\r\n0\r\n\r\n'],
    ['SSH-2.0-OpenSSH\r\n\r\n'], ['HTTP/1.1 200 OK\r\n'], [],
  ]){
    reply=bad;const error=await ask();
    assert.equal(error.code,'transport_error',String(bad[0]));assert.equal(error.message,'fetch failed');
  }
  // Only plain requests to this machine use the socket.
  const {isLoopback}=await import('../server/loopback-http.js');
  assert.deepEqual(['http://127.0.0.1:1/x','http://localhost/x','http://[::1]:2/','https://127.0.0.1/','http://192.168.1.4/','http://u:p@127.0.0.1/','http://127.0.0.1.evil.test/'].map(isLoopback),[true,true,true,false,false,false,false]);
});

test('createWsTransport still connects after the lazy ws import',async t=>{
  const {WebSocketServer}=await import('ws');
  const {createWsTransport}=await import('../server/sdk.js');
  const server=createServer();
  const wss=new WebSocketServer({server,path:'/ws'});
  wss.on('connection',ws=>ws.on('message',raw=>{const m=JSON.parse(raw);ws.send(JSON.stringify({id:m.id,ok:true,result:{ok:true,pong:m.path}}));}));
  await new Promise(r=>server.listen(0,'127.0.0.1',r));
  t.after(()=>{for(const c of wss.clients)c.terminate();server.close();});
  const ws=createWsTransport({url:`http://127.0.0.1:${server.address().port}`});
  const result=await ws('GET','/api/debug');
  assert.equal(result.pong,'/api/debug');
  ws.close?.();
});
