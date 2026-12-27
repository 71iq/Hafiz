import * as THREE from "three";

export const palettes = { lemon: [244, 207, 70], muted: [237, 206, 89], gold: [251, 171, 20] };

function studioReflection() {
  const width = 384,
    height = 192,
    pixels = new Uint8Array(width * height * 4);
  const panels = [
    [-0.91, 0.75, 0.24, 0.11, 0.4, 1],
    [0.89, 0.38, -0.55, 0.075, 0.56, 0.85],
    [-0.5, -0.65, -0.55, 0.32, 0.075, 0.24],
  ];
  for (let row = 0; row < height; row++)
    for (let col = 0; col < width; col++) {
      const lon = ((col + 0.5) / width - 0.5) * 2 * Math.PI,
        lat = ((row + 0.5) / height - 0.5) * Math.PI;
      let intensity = 0;
      for (const [x, y, z, rx, ry, weight] of panels) {
        const yaw = Math.atan2(x, z),
          pitch = Math.atan2(y, Math.hypot(x, z));
        const dx = (Math.atan2(Math.sin(lon - yaw), Math.cos(lon - yaw)) * Math.cos(pitch)) / rx;
        const dy = (lat - pitch) / ry;
        intensity += weight * Math.exp(-Math.pow(dx * dx + dy * dy, 1.35));
      }
      const offset = (row * width + col) * 4;
      pixels.fill(Math.min(255, Math.round(255 * intensity)), offset, offset + 3);
      pixels[offset + 3] = 255;
    }
  const texture = new THREE.DataTexture(pixels, width, height);
  texture.magFilter = texture.minFilter = THREE.LinearFilter;
  texture.wrapS = THREE.RepeatWrapping;
  texture.needsUpdate = true;
  return texture;
}

export function oilMaterial(body, reflection) {
  const uniforms = Object.fromEntries(
    Object.entries({
      body: Number(body),
      oil: new THREE.Vector3(),
      reflection,
      eyeOpen: 1,
      wink: 0,
      gaze: 0,
      eyeY: 0,
      joy: 0,
      eyeArc: 0,
      eyeScale: 0.7,
      browHeight: 0,
      browTilt: 0,
      browLift: 0,
      mouthCurve: 0,
      smile: 1,
      roundMouth: 0,
      tremble: 0,
      blush: 0.5,
      highlight: 1,
      glow: 0,
      fillHeight: 0,
      sweep: -2,
      sweepGain: 1,
      drift: 0,
      breathHeight: 0,
      baseWidth: 0,
      chest: 0,
    }).map(([key, value]) => [key, { value }]),
  );
  return new THREE.ShaderMaterial({
    uniforms,
    transparent: true,
    premultipliedAlpha: true,
    vertexShader: `varying vec3 p; varying vec3 n; uniform float breathHeight,baseWidth; void main(){p=position;vec3 surface=position;vec3 norm=normal;
      if(breathHeight>0.){float u=clamp((p.y-1.36)/1.38,0.,1.);float width=1.+baseWidth*(1.-smoothstep(.45,.85,p.y));float height=1.+breathHeight*2.55*(6.*u*(1.-u))/1.38;surface.x*=width;surface.y+=breathHeight*2.55*u*u*(3.-2.*u);surface.z/=width*height;norm=normal/vec3(width,height,1./(width*height));}
      n=normalMatrix*norm; gl_Position=projectionMatrix*modelViewMatrix*vec4(surface,1.);}`,
    fragmentShader: `precision highp float;
    varying vec3 p; varying vec3 n;
    uniform sampler2D reflection; uniform vec3 oil;
    uniform float body,joy,eyeArc,wink,eyeOpen,gaze,eyeY,eyeScale,browHeight,browTilt,browLift,mouthCurve,smile,roundMouth,tremble,blush,highlight,glow,fillHeight,sweep,sweepGain,drift,chest;
    float bell(vec2 v){return exp(-dot(v,v));}
    float ink(float distance){float aa=max(fwidth(distance)*.60,.0006);return 1.-smoothstep(-aa,aa,distance);}
    void main(){
      vec3 normal=normalize(n); float depth=max(normal.z,0.);
      vec3 reflected=reflect(vec3(0.,0.,-1.),normal);
      float env=texture2D(reflection,vec2(atan(reflected.x,reflected.z)/6.283185+.5+drift,asin(clamp(reflected.y,-1.,1.))/3.141593+.5)).r;
      float key=max(dot(normal,normalize(vec3(-.62,.86,.60))),0.);
      float fill=max(dot(normal,normalize(vec3(.7,.17,.92))),0.);
      // Golden oil has a pale transmitted core, an amber meniscus and a thin reflected rim.
      float pathLength=1.-smoothstep(.1,1.,depth);
      float topLight=smoothstep(-.65,.85,normal.y);
      float backlit=smoothstep(.55,.85,normal.x)*smoothstep(-.7,.15,normal.y);
      vec3 amber=vec3(.86,.33,.021);
      vec3 c=mix(amber,oil+vec3(.02,.015,.0),.08+.92*depth);
      c=mix(c,vec3(1.,.84,.22),.46*topLight+.16*key);
      c=mix(c,vec3(1.,.57,.06),.36*(1.-topLight));
      c=mix(c,vec3(.78,.29,.0),.66*pathLength);
      c=mix(c,vec3(1.,.776,.162),.63*bell(vec2((depth-.51)/.104,(normal.y+.186)/.8)));
      c+=vec3(.12,.112,.08)*key + vec3(.03,.04,.01)*fill;
      c=mix(c,vec3(1.,.88,.37),.82*backlit);
      c=mix(c,vec3(1.,.92,.47),.83*bell(vec2((depth-.24)/.11,(normal.y-.19)/.91)));
      c=mix(c,vec3(.76,.29,.025),.78*(1.-smoothstep(.04,.17,depth)));
      if(body<.5){
        c*=.83+.14*key+.045*fill;
        float softbox=bell(vec2((normal.x+.43)/.32,(normal.y-.60)/.24));
        c=mix(c,vec3(1.,.945,.72),.76*softbox+.14*env);
      }
      if(body>.5){
        float streakX=normal.x+.55-.07*normal.y;
        float box=bell(vec2(streakX/.08,(normal.y-.556)/.135))*smoothstep(1.64,1.88,p.y);
        float lobe=bell(vec2(streakX/.28,(normal.y-.53)/.28));
        float fleck=bell(vec2((streakX-.214)/.052,(normal.y-.49)/.044))*smoothstep(1.73,1.85,p.y)*(1.-smoothstep(2.04,2.16,p.y));
        float transmitted=bell(vec2((normal.x+.17)/.68,(normal.y+.18)/.67));
        c=mix(c,vec3(1.,.864,.315),.65*transmitted);
        c*=1.-vec3(.065,.165,.23)*smoothstep(.24,.92,-normal.y);
        float reflectedFloor=bell(vec2((depth-.353)/.186,(normal.y+.91)/.22));
        c=mix(c,vec3(1.,.79,.23),.875*reflectedFloor);
        c=mix(c,vec3(1.,.95,.71),min(.73,lobe*.56+.49*env));
        c=mix(c,vec3(1.,1.,.941),.95*smoothstep(.13,.36,box+fleck));
        float pool=bell(vec2((normal.x-.54)/.42,(normal.y+.58)/.32));
        float focus=bell(vec2((normal.x-.57)/.31,(normal.y+.62)/.108));
        c=mix(c,vec3(1.,.81,.19),pool*.96);
        float bounce=bell(vec2((normal.y+.725-.29*normal.x)/.14,(normal.x-.65)/.29));
        c=mix(c,vec3(1.,.921,.441),bounce*.82);
        c=mix(c,vec3(1.,.973,.718),focus*.9);
        c=mix(c,vec3(1.,.931,.532),.52*bell(vec2((depth-.46)/.09,(normal.y+.35)/.34)));
        c=mix(c,vec3(.67,.26,.016),.56*smoothstep(2.46,2.77,p.y));
        // Suspended flecks catch the light below the surface. They stay in object space on a turn.
        vec2 mote=p.xy+vec2(.016*normal.x,.047*drift);
        float air=min(length(mote-vec2(.678,.661))-.032,length(mote-vec2(.592,.579))-.014);
        air=min(air,length(mote-vec2(-.73,1.46))-.025);
        air=min(air,length(mote-vec2(.471,1.889))-.019);
        c=mix(c,vec3(1.,.986,.715),.67*ink(air));
        float latitude=p.y+.23*(1.-depth)+.13*p.x*p.x-.040*normal.x;
        float band=sweepGain*(1.-smoothstep(0.,.31,abs(latitude-sweep)))*smoothstep(.04,.5,depth);
        float faceZone=smoothstep(.72,.91,p.y)*(1.-smoothstep(1.43,1.63,p.y));
        float strength=band*(1.-.5*faceZone);
        float lit=glow*(1.-smoothstep(fillHeight-.26,fillHeight+.23,p.y));
        float core=bell(vec2((p.x-.025)/.53,(p.y-1.18)/1.03));
        float opticalPath=smoothstep(.33,.90,depth)*(.27+.73*core);
        vec3 emission=mix(vec3(1.,.914,.659),vec3(1.,.953,.784),smoothstep(.50,1.,core));
        c=mix(c,emission,lit*opticalPath*(1.-.78*lobe));
        c=mix(c,vec3(1.,.923,.601),strength*.92*(1.-.7*box));
        c.g=mix(c.g,c.b+.805*(c.r-c.b),smoothstep(.12,.86,band)*(1.-box));
        if(p.z>0.){
          vec2 shoulder=vec2(-.84,.66);vec2 armEnd=mix(vec2(-.99,.60),vec2(-.045,.63),chest)-shoulder;
          vec2 nearArm=p.xy-shoulder-armEnd*clamp(dot(p.xy-shoulder,armEnd)/dot(armEnd,armEnd),0.,1.);
          c*=1.-vec3(.21,.32,.36)*chest*exp(-dot(nearArm,nearArm)/.023);
          // Reflect two softboxes in the curved iris. The bottom catches the oil's light.
          vec2 cheek=vec2((abs(p.x)-.609)/.199,(p.y-.983)/.125);
          c=mix(c,vec3(1.,.295,.205),(.34+.42*blush)*bell(cheek));
          vec2 freckles=vec2(abs(p.x)-.592,p.y-.985);
          float dots=min(length(freckles-vec2(.073,.02))-.024,length(freckles-vec2(-.011,-.011))-.017);
          c=mix(c,vec3(1.,.86,.60),.83*ink(dots));
          vec2 eye=vec2(abs(p.x-gaze)-.407,p.y-1.25-eyeY);
          float rad=.192*eyeScale*(1.+.10*roundMouth);
          float arc=max(eyeArc,step(0.,p.x)*wink);
          float ey=rad*(.115+.885*eyeOpen); vec2 uv=eye/vec2(rad,ey*1.118);
          float eyeMask=ink((length(uv)-1.)*min(rad,ey));
          vec3 iris=mix(vec3(.132,.06,.049),vec3(.77,.376,.084),smoothstep(.026,1.,-uv.y)*eyeOpen);
          iris=mix(iris,vec3(.088,.043,.048),.96*(1.-smoothstep(.58,.71,length(uv-vec2(0.,.064))))*eyeOpen);
          iris=mix(iris,vec3(.175,.065,.016),smoothstep(.857,.981,length(uv)));
          iris+=vec3(.23,.18,.143)*bell((uv-vec2(-.035,.56))/vec2(.71,.29));
          vec2 glintUV=(p.xy-vec2(sign(p.x)*.407+gaze,1.25+eyeY))/rad;
          float glint=ink(min(length(glintUV-vec2(-.288,.378))-.279,length(glintUV-vec2(.34,-.369))-.115))*smoothstep(.35,.91,eyeOpen);
          if(arc>0.){
            float x=clamp(eye.x/.151,-1.,1.);
            float arcY=.114*(1.-x*x)-.036;
            float spine=arc*.151;
            float along=clamp(eye.x,-spine,spine);
            float endCap=mix(rad,.037,arc);
            float halfHeight=mix(ey*1.118,.037,arc);
            vec2 lens=vec2((eye.x-along)/endCap,(eye.y-arc*arcY)/halfHeight);
            eyeMask=ink((length(lens)-1.)*min(endCap,halfHeight));
            iris=mix(iris,vec3(.16,.073,.048),arc);
            glint*=1.-arc;
          }
          if(roundMouth>0. || tremble>0.){
            float white=ink((length(uv)-1.)*min(rad,ey));
            float wide=roundMouth+.42*tremble;
            c=mix(c,vec3(1.,.967,.861),white*wide*(1.-arc)*smoothstep(.18,.72,eyeOpen));
            eyeMask=mix(eyeMask,ink((length(uv)-.68)*min(rad,ey)),wide*(1.-arc)*smoothstep(.18,.72,eyeOpen));
          }
          c=mix(c,mix(iris,vec3(1.,.995,.98),glint*highlight),eyeMask);
          float bx=(abs(p.x-gaze*.35)-.455)/.128;
          float by=1.586+browHeight+.04*(1.-bx*bx)-.019*bx+browTilt*bx+browLift*sign(p.x);
          float brow=ink(length(vec2(max(abs(bx)-.78,0.)*.111,p.y-by))-.028*clamp(1.-.45*abs(bx),.26,1.));
          c=mix(c,vec3(.34,.122,.023),brow);
          float halfWidth=.135+.036*mouthCurve+.055*joy;
          float x=clamp(p.x/halfWidth,-1.,1.);
          float top=1.024+(.062+.009*mouthCurve-.045*joy)*smile*x*x;
          top+=.029*tremble*sin(7.8*x);
          float bottom=top-.204*joy*(1.-x*x);
          float opening=length(vec2(p.x-halfWidth*x,p.y-clamp(p.y,bottom,top)));
          float mouth=ink(opening-(.026-.009*joy));
          float tongue=ink(length(vec2(p.x*.77,p.y-.765))-.151)*smoothstep(.53,.97,joy);
          if(roundMouth>0.){
            vec2 o=(p.xy-vec2(0.,.947))/vec2(.107,.131);
            mouth=mix(mouth,ink((length(o)-1.)*.107),roundMouth);
            tongue+=roundMouth*ink((length(o-vec2(0.,-1.08))-.65)*.107);
          }
          c=mix(c,mix(vec3(.202,.066,.047),vec3(1.,.402,.34),tongue),mouth);
        }
      }
      float opacity=1.-.09*pow(1.-depth,3.); gl_FragColor=vec4(clamp(c,0.,1.)*opacity,opacity);
    }`,
  });
}

export { studioReflection };
