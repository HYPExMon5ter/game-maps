#version 330
uniform sampler2D plate;
uniform sampler2D alt;
uniform vec4 frame;
uniform vec3 accent;
uniform float time,blend,deck;
uniform int mode;
uniform float shake;
uniform vec2 beacon;
in vec2 uv;
out vec4 frag;
const float PI=3.14159265;
uniform vec2 ratio;
float sat(float a){return clamp(a,0.,1.);}
float hash(vec2 p) {return fract(52.982*fract(dot(p,vec2(.06711,.0058388))));}
float line(float d,float halfw){return 1.-smoothstep(halfw,halfw+.0013,abs(d));}
float ring(vec2 p,float rad,float w){return line(length(p)-rad,w);}
float marker(vec2 p,float r,float phase){
  float a=atan(p.y,p.x);
  float ticks=smoothstep(.936,.993,cos(60.*a-2.*phase));
  float majors=smoothstep(.99,.997,cos(12.*a-0.4*phase));
  float rr=length(p);
  return ring(p,r,.00035)*.6+ring(p,r+.037,.00025)*.28+
  ticks*line(rr-r-.012,.006)*.56+majors*line(rr-r-.016,.012)*.65+
  ring(p,r+.025,.0011)*step(.91,cos(4.*a-phase));
}
float topo(vec2 p){
  float alt=sin(2.6*p.x+2.*cos(p.y*3.))+sin(3.7*p.y+.57*sin(p.x*7.))+.17*sin(p.x*7.9+p.y*5.)+.06*cos(p.y*16.-p.x*11.);
  float pos=abs(fract(alt*5.3)-.5)/max(.002,fwidth(alt*5.3));
  return (1.-smoothstep(.17,1.07,pos))*(.56+.44*cos(alt*5.3));
}
void main(){
  vec2 p=uv;
  vec2 q=frame.xy+frame.zw*p;
  if (shake>0.)q+=shake*.005*vec2(sin(p.y*12.+time),cos(p.x*8.));
  vec3 c=texture(plate,q).rgb;
  if(blend>=0.){
    float f=blend*1.56-.26-p.x-.12*(p.y-.5);
    c=mix(c,texture(alt,q).rgb,smoothstep(-.045,.045,f));
    c+=accent*.23*exp(-abs(f)*28.)+vec3(.52)*exp(-abs(f)*410.);
  }
  float l=dot(c,vec3(.21,.715,.075));
  c=max(vec3(0.),mix(vec3(l),c,1.09)*1.045-.010);
  float edge=length((p-.5)*vec2(1.1,.96));
  c*=1.-.31*smoothstep(.33,.82,edge);
  float L=1.-smoothstep(.215,.655,p.x);
  float R=1.-smoothstep(.225,.646,1.-p.x);
  float B=smoothstep(.39,.969,p.y);
  vec3 ink=vec3(.026,.042,.060);
  float shade=0.;
  if(mode==0)shade=.94*B;
  if(mode==1)shade=max(.95*L,.27*B);
  if(mode==2)shade=max(.95*R,.22*B);
  if(mode==3)shade=.68+.21*smoothstep(.0,.54,edge);
  if(mode==4)shade=.09+.77*B+.34*L*smoothstep(.16,.7,p.y);
  if(mode==5)shade=.48+.45*L;
  if(mode==6)shade=.08+.82*B;
  if(mode==7)shade=.28+.55*(1.-smoothstep(.08,.8,edge));
  if(mode==8)shade=.08;
  if(mode==9)shade=.86*R+.08;
  if(mode==10)shade=.8*(1.-smoothstep(.24,.76,p.x))+.13;
  if(mode==11)shade=max(.56*(1.-smoothstep(.14,.43,p.y)),.89*smoothstep(.42,.79,p.y));
  c=mix(c,ink,sat(shade));
  if(mode==1||mode==2||mode==5||mode==9||mode==10){
    float fade=pow(mode==2||mode==9?R:L,2.);
    c+=accent*(.11*topo((uv-.5)*ratio+vec2(time*.014,0.))+.006)*fade;
  }
  if (mode==3||mode==7){
    c+=accent*topo((p-.5)*ratio+vec2(.011*time,.02*time))*.095;
    vec2 center=(p-.5)*ratio;
    c+=accent*.11*marker(center,.359+.012*cos(time*.83),time*.48);
    c+=vec3(.085,.041,.11)*exp(-length(center*vec2(1.,1.2))*3.);
  }
  if(beacon.x>-.1){
    vec2 d=(uv-beacon)*ratio;
    float r=length(d);
    float f=fract(max(0.,time-.12)*.67);
    float k=(1.-pow(1.-f,2.))*.16;
    float draw=smoothstep(0.,.45,time);
    c+=accent*draw*(.79*ring(d,.042+k,.0019)*(1.-f)+.47*marker(d,.080,time));
    c+=vec3(.75)*ring(d,.045,.0012)*draw;
  }
  if(deck>0.){
    c=mix(c,ink,.04*deck);
  }
  c+=(hash(floor(p*vec2(1920.,1080.))+floor(time*13.))-.5)*.011;
  frag=vec4(c,1.);
}
