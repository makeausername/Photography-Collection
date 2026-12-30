export const maxStops=16;
export function validateTour(data){
  if(!Array.isArray(data)||data.length>maxStops)throw Error('每幅全景最多可设 16 个巡游镜头');
  return data.map(stop=>{
    const result={};
    for(const [key,low,high] of [['yaw',-180,180],['pitch',-90,90],['hfov',40,120],['seconds',2,60]]){
      const value=stop?.[key];
      if(!Number.isFinite(value)||value<low||value>high)throw Error('巡游角度、视野或时长超出范围');
      result[key]=value;
    }
    return result;
  });
}
const mix=(a,b,t)=>a+(b-a)*t;
export const ease=t=>t*t*(3-2*t);
const turn=angle=>((angle%360+540)%360)-180;
const clamp=(x,limit)=>Math.max(-limit,Math.min(limit,x));

// Each recorded duration belongs to the leg arriving at that stop.
// Include the authored starting view in the loop, even for one-stop tours.
export function route(start,stops){
  if(!stops.length)return seconds=>{
    const phase=seconds*Math.PI/90;
    return {yaw:turn(start.yaw+seconds*2),pitch:clamp(start.pitch-5*Math.sin(phase*2),90),
      hfov:Math.max(40,start.hfov-6*(1-Math.cos(phase*2)))};
  };
  const last=stops.at(-1);
  const legs=[...stops,{...start,seconds:Math.max(6,Math.abs(turn(start.yaw-last.yaw))/6,Math.abs(start.pitch-last.pitch)/6)}];
  const duration=legs.reduce((sum,s)=>sum+s.seconds,0);
  return elapsed=>{
    let from=start,time=elapsed%duration;
    for(const to of legs){
      if(time<=to.seconds){
        const t=ease(time/to.seconds);
        return {yaw:turn(from.yaw+t*turn(to.yaw-from.yaw)),pitch:mix(from.pitch,to.pitch,t),hfov:mix(from.hfov,to.hfov,t)};
      }
      time-=to.seconds;from=to;
    }
    return start;
  };
}
