import {Mesh,PlaneGeometry,ShaderMaterial,Vector2} from 'three';
import {ease} from '../public/tour.js';

// Inverse stereographic projection on the original sphere. Use the viewer's
// protected base texture, context and render loop, with no second bitmap.
export function planetLens(viewer){
  const root=viewer.renderer.mesh;
  if(!root.material.map)return null;
  const uniforms={
    panorama:{value:root.material.map},scale:{value:new Vector2()},
    bearing:{value:new Vector2()},tilt:{value:new Vector2()},
    projection:{value:1},opacity:{value:1}
  };
  const material=new ShaderMaterial({
    depthTest:false,depthWrite:false,transparent:true,uniforms,
    vertexShader:`
      varying vec2 coord;
      void main(){coord=position.xy;gl_Position=vec4(position.xy,0.,1.);}
    `,
    fragmentShader:`
      varying vec2 coord;
      uniform sampler2D panorama;
      uniform vec2 scale,bearing,tilt;
      uniform float opacity,projection;
      void main(){
        vec2 q=coord*scale;
        // (2x,2y,1-r²) at nadir, perspective (x,y,1) at the landing.
        float z=1.-projection*dot(q,q);
        vec2 xy=q*(1.+projection);
        float h=tilt.y*z-tilt.x*xy.y;
        float y=tilt.x*z+tilt.y*xy.y;
        float x=bearing.y*xy.x+bearing.x*h;
        float f=bearing.y*h-bearing.x*xy.x;
        vec2 uv=vec2(.5+atan(x,f)/6.283185307,.5+atan(y,length(vec2(x,f)))/3.141592654);
        gl_FragColor=vec4(texture2D(panorama,uv).rgb,opacity);
      }`
  });
  const plane=new Mesh(new PlaneGeometry(2,2),material);
  plane.frustumCulled=false;plane.renderOrder=1000;root.add(plane);
  const start={...viewer.getPosition()};
  const vf=()=>Math.tan(viewer.state.vFov*Math.PI/360);
  const original=vf();
  return {
    draw(t,manual=false){
      const {width,height}=viewer.state.size;
      const p=viewer.getPosition(),aspect=width/Math.max(1,height);
      const k=1-ease(Math.max(0,(t-.15)/.85));
      const pitch=manual?-Math.PI/2+Math.max(-.87,Math.min(.87,p.pitch-start.pitch)):
        p.pitch+(-Math.PI/2-p.pitch)*k;
      const yaw=p.yaw-(manual?0:.55*(1-ease(t)));
      const radius=1.34/Math.min(1,aspect)*(manual?Math.max(.28,Math.min(3,vf()/original)):1);
      const size=vf()*Math.pow(radius/vf(),k);
      uniforms.scale.value.set(aspect*size,size);
      uniforms.bearing.value.set(Math.sin(yaw),Math.cos(yaw));
      uniforms.tilt.value.set(Math.sin(pitch),Math.cos(pitch));
      uniforms.projection.value=k;
      uniforms.opacity.value=Math.min(1,(1-t)*12);
      viewer.needsUpdate();
    },
    dispose(){
      root.remove(plane);material.dispose();plane.geometry.dispose();
      viewer.needsUpdate();
    }
  };
}
