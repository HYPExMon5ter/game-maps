#version 330
uniform sampler2D ink;
uniform vec4 region;
uniform vec4 color;
uniform vec4 reveal;
uniform vec2 slope;
in vec2 uv;
out vec4 frag;
void main(){
  vec2 q=uv;
  q.x+=slope.x*(q.y-.5);
  q.y+=slope.y*(q.x-.5);
  if(q.x<reveal.x||q.y<reveal.y||q.x>reveal.z||q.y>reveal.w)discard;
  vec4 px=texture(ink,region.xy+q*region.zw);
  frag=px*color;
}
