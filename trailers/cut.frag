#version 330
uniform sampler2D prior;
uniform sampler2D next;
uniform vec3 accent;
uniform float amount, fade;
uniform int effect;
in vec2 uv;
out vec4 frag;
const float PI=3.14159265;
const vec2 scale=vec2(1.77777778,1.);
float sat(float x){return clamp(x,0.,1.);}
vec3 A(vec2 p){return texture(prior,clamp(p,.001,.999)).rgb;}
vec3 B(vec2 p){return texture(next,clamp(p,.001,.999)).rgb;}
float hash(vec2 p){
    vec3 k=fract(vec3(p.xyx)*vec3(.1031,.103,.0973));
    k+=dot(k,k.yzx+33.33);
    return fract((k.x+k.y)*k.z);
}
float noise2(vec2 p){
    vec2 i=floor(p),q=smoothstep(0.,1.,fract(p));
    return mix(mix(hash(i),hash(i+vec2(1,0)),q.x),
               mix(hash(i+vec2(0,1)),hash(i+1.),q.x),q.y);
}
float terrain(vec2 p){
    return .53*noise2(p)+.28*noise2(2.11*p+8.)+.13*noise2(4.22*p-3.)+.06*noise2(8.1*p+2.);
}
vec3 lens(float u, float power){
    vec3 sum=vec3(0.);
    for(int i=0;i<21;i++){
        float ang=float(i)*2.399963;
        vec2 d=vec2(cos(ang),sin(ang))*sqrt(float(i)/21.)/scale*.019*power;
        sum+=mix(A(uv+d),B(uv-d),smoothstep(.27,.73,u));
    }
    return sum/21.;
}
vec3 wipe(float u){
    float k=smoothstep(0.,1.,u);
    float arc=sin(PI*u);
    vec2 p=uv-.5;
    vec2 d=p*scale;
    if(effect==1){
        // Three moving map leaves fold in behind the product mark.
        float pos=(uv.x+.145*uv.y)*2.72;
        float r=smoothstep(0.,1.,(u-.081*floor(pos))*1.35);
        float edge=r*1.08-.04-fract(pos);
        vec2 q=.5+p*(1.-.036*arc);
        vec3 col=mix(A(q),B(q),smoothstep(-.002,.002,edge));
        return col*(1.-.35*arc*exp(-abs(edge)*6.))+.53*accent*exp(-abs(edge)*169.)*arc;
    }
    if(effect==2){
        // Tilted, layered contour lines close over the departing image.
        float l=terrain(uv*vec2(4.7,3.2)+vec2(.07*u,.14*u));
        float f=k*1.62-.34-uv.x*.74-uv.y*.12-(l-.48)*.58;
        vec3 c=mix(A(uv),B(uv),smoothstep(-.004,.004,f));
        float contour=exp(-abs(f)*510.)+.5*exp(-abs(f+.026)*650.)+.28*exp(-abs(f+.064)*650.);
        return c*(1.-.54*exp(-abs(f+.014)*21.))+accent*arc*contour*.88;
    }
    if(effect==3){
        // A compass needle draws the reveal, with graduations on the outer ring.
        float r=length(d);
        float angle=atan(d.x,-d.y)/(2.*PI)+.5;
        float f=k*1.16-.08-angle;
        vec3 c=mix(A(uv),B(uv),smoothstep(-.024,.024,f));
        float spoke=exp(-abs(f)*490.*(r+.3));
        float tick=smoothstep(.966,.995,cos(angle*120.*PI))*smoothstep(.326,.33,r)*(1.-smoothstep(.345,.35,r));
        return c*(1.-.22*arc)+accent*arc*(.77*spoke+.48*tick+.53*exp(-abs(r-.32)*920.));
    }
    if(effect==4){
        // Staggered field-guide tiles, staggered by position and local jitter.
        vec2 cells=vec2(10.,6.);
        vec2 id=floor(uv*cells), local=fract(uv*cells)-.5;
        float delay=(id.x+.62*id.y)*.037+hash(id)*.152;
        float f=smoothstep(.0, .39, u-delay);
        vec2 q=uv-local/cells*.14*sin(f*PI);
        float border=smoothstep(.468,.488,max(abs(local.x),abs(local.y)));
        return mix(A(q),B(q),smoothstep(.27,.73,f))*(1.-.23*sin(f*PI))+accent*border*.45*sin(f*PI);
    }
    if(effect==5 || effect==6){
        // Foam coming from below or a refracting waterline traveling downwards.
        bool dive=effect==6;
        float y=dive ? uv.y : 1.-uv.y;
        float ripple=.036*sin(uv.x*7.8+u*4.)+.009*sin(uv.x*21.-5.*u);
        if(!dive)ripple+=.11*(uv.x-.5);
        float edge=k*1.38-.19-y-ripple*arc;
        float crest=exp(-abs(edge)*21.)*arc;
        vec2 off=vec2(.008*sin(uv.y*31.+u*12.),.036*cos(uv.x*11.-u*7.))*crest;
        vec3 c=mix(A(uv+off),B(uv-off),smoothstep(-.032,.032,edge));
        float line=exp(-abs(edge)*670.);
        if(!dive)line+=.56*exp(-abs(edge+.017+.007*sin(uv.x*17.))*700.);
        return mix(c,accent,crest*.21)+accent*arc*line*.62;
    }
    if(effect==7){
        float f=terrain(uv*vec2(3.7,2.3)+vec2(.14*u,-.37*u));
        float delta=1.68*k-.33-(1.-uv.y)*.57-f*.43;
        float amount=smoothstep(-.26,.26,delta);
        vec2 shift=vec2(.011,.003)*arc*(f-.5);
        vec3 c=mix(A(uv-shift),B(uv+shift),amount);
        return mix(c,vec3(.77,.82,.86),arc*.37*(1.-smoothstep(.04,.38,abs(delta)))*(.53+f));
    }
    if(effect==8){
        float dist=length(d)-k*1.14+.042;
        vec3 c=mix(B(.5+p*(.9+.1*k)),A(.5+p*(1.-.06*k)),smoothstep(-.021,.021,dist));
        return c+accent*arc*(.16*exp(-abs(dist)*17.)+.66*exp(-abs(dist)*520.));
    }
    if(effect==9)return mix(A(uv),B(uv),k);
    if(effect==10)return lens(u,arc*arc);
    if(effect==11){
        float f=.6*k-.024-abs(uv.y-.5+.06*p.x);
        vec3 c=mix(A(uv),B(.5+p*(.947+.053*k)),smoothstep(-.017,.017,f));
        return c+accent*arc*.33*exp(-abs(f)*540.);
    }
    if(effect==12){
        float f=(1.-k)*1.28-.14-uv.x+.135*p.y;
        vec2 shift=vec2(.21,0.);
        vec3 c=mix(B(uv-(1.-k)*shift),A(uv+k*shift),smoothstep(-.034,.034,f));
        return c*(1.-.31*exp(-abs(f)*13.)*arc)+.4*arc*accent*exp(-abs(f)*380.);
    }
    if(effect==13 || effect==14){
        bool outFrame = u<.5;
        float strength=pow(1.-abs(2.*u-1.),2.5);
        float z=effect==13 ? .31 : .115;
        vec3 col=vec3(0.);
        for(int i=0;i<11;i++){
            float zoom=1.-z*strength*(.5+.09*float(i));
            vec2 q=.5+p*zoom;
            col+=outFrame?A(q):B(q);
        }
        return col/11.+strength*accent*.049;
    }
    return B(uv);
}
void main(){
    vec3 color=effect==0?B(uv):wipe(sat(amount));
    frag=vec4(color*fade,1.);
}
