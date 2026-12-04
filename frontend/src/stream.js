export function socketURL(api,path){
  const u=new URL(`${api}${path}`,window.location.origin);
  u.protocol=u.protocol==='https:'?'wss:':'ws:';
  return u.href;
}
// A single socket per mounted consumer, bounded retries, and observable failures.
export function connectStream(api,path,onData,onState){
  let ws,timer,watchdog,closed=false,delay=500;
  function connect(){
    if(closed)return;
    onState('connecting');
    const socket=new WebSocket(socketURL(api,path));
    ws=socket;
    let openedAt=0,lastMessage=Date.now(),failure='';
    const active=()=>!closed&&ws===socket;
    socket.onopen=()=>{if(active()){openedAt=Date.now();lastMessage=openedAt;onState('open');}};
    socket.onmessage=e=>{
      if(!active())return;
      lastMessage=Date.now();
      try{onData(JSON.parse(e.data));}catch(err){console.error('Market stream message failed',err);failure='Invalid market stream message; check browser console';socket.close(4001);}
    };
    socket.onerror=()=>{if(active())failure='Browser WebSocket transport error; check backend and Vite proxy';};
    socket.onclose=e=>{
      clearInterval(watchdog);
      if(!active())return;
      if(openedAt&&Date.now()-openedAt>10000)delay=500;
      onState('disconnected',`${failure||'Browser WebSocket disconnected'} (code ${e.code}${e.reason?': '+e.reason:''}); reconnecting…`);
      timer=setTimeout(connect,delay);delay=Math.min(10000,delay*2);
    };
    watchdog=setInterval(()=>{if(active()&&Date.now()-lastMessage>15000){failure='No backend stream messages for 15 seconds';socket.close(4000);}},5000);
  }
  connect();
  return {close(){closed=true;clearTimeout(timer);clearInterval(watchdog);if(ws){ws.onclose=null;ws.close();}},refresh(){if(ws?.readyState===WebSocket.OPEN)ws.send('refresh');},send(message){if(ws?.readyState===WebSocket.OPEN)ws.send(message);}};
}
