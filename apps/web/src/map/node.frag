in vec3 tint;
in float opacity;
flat in float shape;
out vec4 outColor;
void main(){
  vec2 p=(gl_PointCoord-.5)*4.8;
  vec2 q=abs(p);
  float d=length(p);
  if(shape==1.)d=q.x+q.y;
  if(shape==2.)d=max(q.x,q.y)*1.13;
  if(shape==3.)d=max(q.x*.866-p.y*.5,p.y)*1.55;
  if(shape==4.)d=max(q.y,q.x*.866+q.y*.5);
  if(opacity<.01 || d>2.38)discard;
  float aa=max(fwidth(d),.045);
  float fill=1.-smoothstep(.88-aa,.88+aa,d);
  float rim=1.-smoothstep(aa,aa*2.5,abs(d-.90));
  float halo=exp(-2.8*max(0.,d-.86))*.38;
  vec3 value=mix(tint*.78,mix(tint,vec3(1.),.65),rim);
  outColor=vec4(value,max(fill,max(rim,halo))*opacity);
}
