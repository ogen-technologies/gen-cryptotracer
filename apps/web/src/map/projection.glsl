uniform vec2 viewport;
uniform vec2 center;
uniform vec4 rotation;
uniform float scale;
uniform float rowSpread;
uniform float horizontalSpacing;
uniform float inverseDistance;
float viewDepth(vec3 p){ return p.y*rowSpread*rotation.w+(p.z*rotation.x-p.x*rotation.y)*rotation.z; }

uniform float clockTime;
uniform float selected;
float progressAt(float start) {
  float t=clamp((clockTime-start)/0.38,0.,1.);
  return t*t*(3.-2.*t);
}
vec2 projectPoint(vec3 p) {
  float x=p.x*rotation.x+p.z*rotation.y;
  float z=p.z*rotation.x-p.x*rotation.y;
  return center+scale*vec2(x*horizontalSpacing,p.y*rowSpread*rotation.z-z*rotation.w)/max(.5,1.-viewDepth(p)*inverseDistance);
}
vec4 clipPoint(vec2 p) {return vec4(p/viewport*vec2(2.,-2.)+vec2(-1.,1.),0.,1.);}
