in vec4 color;
in float along;
in vec3 bary;
uniform bool arrow;
uniform float pixelRatio;
flat in float context;
flat in float rimWidth;
out vec4 outColor;
void main(){
  if(!arrow && context>1.5 && mod(along,5.)>1.5)discard;
  if(!arrow && context>.5 && context<1.5 && mod(along,8.)>4.)discard;
  outColor=color;
  if(arrow){
    vec3 distances=bary/max(fwidth(bary),vec3(.001));
    float edge=min(distances.x,min(distances.y,distances.z));
    float rim=pixelRatio*rimWidth;
    outColor.rgb=mix(vec3(.045,.085,.13),color.rgb,smoothstep(.55*rim,1.4*rim,edge));
  }
}
