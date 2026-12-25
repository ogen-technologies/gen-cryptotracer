layout(location=0) in vec3 origin;
layout(location=1) in vec3 target;
layout(location=2) in vec4 timesSizeShape;
layout(location=3) in vec4 tintIndex;
layout(location=4) in vec3 nodeOpacity;
uniform float pixelRatio;
uniform float markerScale;
out vec3 tint;
out float opacity;
flat out float shape;
void main() {
  float born=progressAt(timesSizeShape.y);
  vec3 p=mix(origin,target,progressAt(timesSizeShape.x));
  gl_Position=clipPoint(projectPoint(p));
  gl_Position.z=clamp(-viewDepth(p)*inverseDistance,-.95,.95);
  float density = timesSizeShape.z >= 7. || tintIndex.w == selected ? 1. : markerScale;
  gl_PointSize=(timesSizeShape.z*4.8)*pixelRatio*(.48+.52*born)*density/max(.5,1.-viewDepth(p)*inverseDistance);
  shape=timesSizeShape.w;
  float overview = inverseDistance > 0. ? nodeOpacity.x : 1.;
  opacity = born * (selected < 0. ? overview : selected == tintIndex.w ? 1. : nodeOpacity.y);
  opacity *= nodeOpacity.z;
  tint=tintIndex.rgb;
}
