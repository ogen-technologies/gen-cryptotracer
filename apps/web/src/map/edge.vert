layout(location=0) in vec3 aOrigin;
layout(location=1) in vec3 aTarget;
layout(location=2) in vec3 bOrigin;
layout(location=3) in vec3 bTarget;
layout(location=4) in vec4 timesLane;
layout(location=5) in vec4 tintAlpha;
layout(location=6) in vec4 ends;
layout(location=7) in vec4 style;
uniform bool arrow;
uniform float curveSegments;
uniform float backgroundLinkOpacity;
uniform float markerScale;
out vec4 color;
out float along;
out vec3 bary;
flat out float context;
flat out float rimWidth;
void main(){
  int vertexID=gl_VertexID;
  bool reverseArrow=arrow && vertexID>=3;
  // In mixed batches, clip unused triangles before computing the curve.
  if(arrow && (reverseArrow?style.z<2.:mod(style.z,2.)<.5)){
    gl_Position=vec4(2.,2.,0.,1.);
    return;
  }
  if(reverseArrow)vertexID-=3;
  vec2 a=projectPoint(mix(aOrigin,aTarget,progressAt(timesLane.x)));
  vec2 d=projectPoint(mix(bOrigin,bTarget,progressAt(timesLane.y)));
  vec2 delta=d-a;
  float lengthPx=length(delta);
  vec2 normal=vec2(-delta.y,delta.x)/max(.001,lengthPx);
  vec2 offset=normal*timesLane.w*12.;
  if(abs(delta.x)<18.)offset.x+=min(28.,abs(delta.y)*.25);
  vec2 b=a+vec2(delta.x*.49,0.)+offset;
  vec2 c=d-vec2(delta.x*.49,0.)+offset;
  if(inverseDistance>0.){
    vec2 bend=normal*(timesLane.w*12.+min(14.,lengthPx*.055));
    b=a+delta*.33+bend;c=d-delta*.33+bend;
  }
  bool loop=ends.x==ends.y;
  if(loop){float r=17.+abs(timesLane.w)*9.;b=a+vec2(-r*1.65,-r*2.7);c=a+vec2(r*1.65,-r*2.7);}
  float visible=progressAt(timesLane.z);
  float u=float(vertexID/2)/curveSegments;
  bool measured=style.y>=0.;
  float span=loop?72.:lengthPx;
  if(arrow && (visible<.78||span<(measured?minSpan:standardMinSpan))){
    gl_Position=vec4(2.,2.,0.,1.);
    return;
  }
  float at=measured?(style.z>2.5?doubleAt:singleAt):standardAt;
  float t=arrow?(reverseArrow?1.-at:at):(ends.w>.5?1.-visible+u*visible:u*visible);
  float s=1.-t;
  vec2 p=s*s*s*a+3.*s*s*t*b+3.*s*t*t*c+t*t*t*d;
  vec2 derivative=3.*(s*s*(b-a)+2.*s*t*(c-b)+t*t*(d-c));
  vec2 dir=derivative/max(.001,length(derivative)),perp=vec2(-dir.y,dir.x);
  bool adjacent=selected==ends.x||selected==ends.y;
  float width=max(style.y*mix(minFlowScale,1.,markerScale),style.x>.5?pathHalfWidth:(adjacent?adjacentHalfWidth:mix(thinHalfWidth,fullHalfWidth,markerScale)));
  rimWidth=min(outlineWidth,width);
  if(reverseArrow)dir=-dir;
  bary=vec3(1.);
  if(arrow){
    float nominal=measured?headScale*min(baseLength+widthFactor*style.y,span*spanFraction):standardLength;
    float aspect=measured?halfWidth:standardHalfWidth/standardLength;
    float wing=min(maxHeadLength*aspect,max(nominal*aspect,width*wingStrokeRatio+wingClearance));
    float head=min(wing/aspect,span*(style.z>2.5?doubleSpanLimit:singleSpanLimit));
    float tip=head*(measured?tipFraction:standardTip/standardLength);
    if(vertexID==0)p+=dir*tip;
    else p+=dir*(tip-head)+perp*(vertexID==1?wing:-wing);
    bary=vec3(0.);bary[vertexID]=1.;
  }else p+=perp*(vertexID%2==0?width:-width);
  context=ends.z;
  along=t*span;
  float alpha=selected<0.?tintAlpha.a:(style.x>.5?1.:(adjacent?.96:.13));
  if(arrow)alpha=max(alpha,(measured?1.:markerScale)*(selected<0.||adjacent||style.x>.5?opacity:peripheralOpacity));
  if(style.x<-.5)alpha=max(alpha,.74);
  else if(!adjacent && style.x<.5)alpha*=measured?sqrt(backgroundLinkOpacity):backgroundLinkOpacity;
  float front=ends.w>.5?1.-t:t;
  float tip=visible>0. && visible<1.?smoothstep(.0,.12,.12-abs(front-visible))*(1.-visible):0.;
  color=vec4(mix(tintAlpha.rgb,vec3(.90,1.,1.),tip*.75),alpha*style.w*min(1.,visible*3.));
  gl_Position=clipPoint(p);
}
