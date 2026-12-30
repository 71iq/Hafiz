import * as THREE from "three";

export const palettes = { lemon: [244, 207, 70], muted: [237, 206, 89], gold: [224, 179, 45] };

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
      emphasis: 0,
      sclera: 0,
      wet: 0,
      squeeze: 0,
      clench: 0,
      gape: 0,
      glow: 0,
      fillHeight: 0,
      sweep: -2,
      sweepGain: 1,
      drift: 0,
      chest: 0,
    }).map(([key, value]) => [key, { value }]),
  );
  return new THREE.ShaderMaterial({
    uniforms,
    vertexShader: `varying vec3 p; varying vec3 n;
    void main(){
      p=position;
      n=normalMatrix*normal;
      gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);
    }`,
    fragmentShader: `precision highp float;
    varying vec3 p; varying vec3 n;
    uniform sampler2D reflection; uniform vec3 oil;
    uniform float body,joy,eyeArc,wink,eyeOpen,gaze,eyeY,eyeScale,browHeight,browTilt,browLift,mouthCurve,smile,roundMouth,tremble,blush,highlight,glow,fillHeight,sweep,sweepGain,drift,chest;
    uniform float emphasis,sclera,wet,squeeze,clench,gape;
    float bell(vec2 v){return exp(-dot(v,v));}
    float ink(float distance){float aa=max(fwidth(distance)*.60,.0006);return 1.-smoothstep(-aa,aa,distance);}
    float sq(float x){return x*x;}
    void main(){
      vec3 normal=normalize(n); float depth=max(normal.z,0.);
      vec3 reflected=reflect(vec3(0.,0.,-1.),normal);
      float env=texture2D(reflection,vec2(atan(reflected.x,reflected.z)/6.283185+.5+drift,asin(clamp(reflected.y,-1.,1.))/3.141593+.5)).r;
      float key=max(dot(normal,normalize(vec3(-.62,.86,.60))),0.);
      float fill=max(dot(normal,normalize(vec3(.7,.17,.92))),0.);
      // Soft shading around the silhouette keeps the body and limbs solid gold.
      float edge=1.-smoothstep(.38,.98,depth);
      vec3 c=oil-vec3(.055,.097,.116)*edge;
      c=mix(c,oil-vec3(.137,.165,.118),1.-smoothstep(.02,.34,depth));
      c+=vec3(.01,.014,.004)*(key-.5);
      if(body<.5){
        c*=.84+.17*key+.06*fill;
        float softbox=bell(vec2((normal.x+.43)/.36,(normal.y-.60)/.27));
        c=mix(c,vec3(1.,.879,.46),.62*softbox+.12*env);
      } else {
        c=mix(c,vec3(.978,.736,.235),.82*smoothstep(2.06,2.74,p.y));
        c=mix(c,vec3(1.,.853,.37),env*.29*(1.-smoothstep(-.3,.25,normal.x)));
        float lens=bell(vec2((normal.x-.73)/.20,(normal.y+.38)/.58));
        c=mix(c,vec3(.99,.759,.16),lens*.65);
        float streakX=p.x+.38-.36*(p.y-1.80);
        float box=bell(vec2(streakX/.056,(p.y-1.80)/.257));
        float lobe=bell(vec2(streakX/.132,(p.y-1.82)/.45));
        c=mix(c,vec3(1.,.89,.51),lobe*.85);
        c=mix(c,vec3(1.,.985,.81),smoothstep(.07,.75,box)*smoothstep(1.43,1.82,p.y)*.98);
        float pool=bell(vec2((normal.x-.60)/.47,(normal.y+.59)/.31));
        float focus=bell(vec2((normal.x-.64)/.21,(normal.y+.60)/.22));
        c=mix(c,vec3(1.,.795,.22),pool*.95);
        c=mix(c,vec3(1.,.905,.47),focus*.98);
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
          c=mix(c,vec3(1.,.295,.205),min(.94,.34+.42*blush)*bell(cheek/(1.+.26*emphasis)));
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
          // Keep the original iris, catchlights and eye spacing at every intensity.
          if(sclera>0.){
            float wide=sclera*(1.-arc)*smoothstep(.18,.72,eyeOpen);
            c=mix(c,vec3(1.,.967,.861),eyeMask*wide);
            eyeMask=mix(eyeMask,ink((length(uv)-.68)*min(rad,ey)),wide);
          }
          if(wet>0.){
            // Broad, luminous waterline and a second reflection from below.
            float pool=smoothstep(.34,.49,-uv.y-.15*uv.x*uv.x);
            iris=mix(iris,vec3(.24,.75,1.),.85*pool*wet);
            iris+=vec3(.38,.45,.49)*wet*exp(-sq((uv.y+.44+.15*uv.x*uv.x)/.082));
            glint=max(glint,wet*ink(length(uv-vec2(.37,.22))-.148)*smoothstep(.35,.91,eyeOpen));
          }
          if(squeeze>0.){
            // A pinched eyelid forms a pair of creases meeting at the nose.
            vec2 fold=vec2(eye.x,abs(eye.y))/eyeScale+vec2(.111,0.);
            vec2 tangent=vec2(.272,.122);
            float t=clamp(dot(fold,tangent)/dot(tangent,tangent),0.,1.);
            float crease=length(fold-t*tangent);
            eyeMask=mix(eyeMask,ink((crease-.044)*eyeScale),squeeze);
            iris=mix(iris,vec3(.18,.055,.045),squeeze);
            glint*=1.-squeeze;
          }
          c=mix(c,mix(iris,vec3(1.,.995,.98),glint*highlight),eyeMask);
          float bx=(abs(p.x-gaze*.35)-.455)/.128;
          float by=1.586+browHeight+.04*(1.-bx*bx)-.019*bx+browTilt*bx+browLift*sign(p.x);
          float brow=ink(length(vec2(max(abs(bx)-.78,0.)*.111,p.y-by))-.028*clamp(1.-.45*abs(bx),.26,1.));
          c=mix(c,vec3(.34,.122,.023),brow);
          float halfWidth=(.135+.036*mouthCurve+.055*joy)*(1.+.51*emphasis);
          float x=clamp(p.x/halfWidth,-1.,1.);
          float top=1.024-.146*emphasis+(.062+.009*mouthCurve-.045*joy)*smile*x*x*(1.+.54*emphasis);
          top+=.029*tremble*sin(7.8*x);
          float bottom=top-(.204+.103*emphasis)*joy*(1.-x*x);
          float opening=length(vec2(p.x-halfWidth*x,p.y-clamp(p.y,bottom,top)));
          float mouth=ink(opening-(.026+.022*emphasis-.009*joy));
          float tongue=ink(length(vec2(p.x*.77,p.y-.765))-.151)*smoothstep(.53,.97,joy);
          float teeth=0.;
          if (clench>0.){
            float bite=abs(p.y-.82+.061*x*x)-.117;
            float box=length(max(vec2(abs(p.x)-.243,bite+.05),0.))-.066;
            mouth=mix(mouth,ink(box-.025),clench);
            float seam=abs(p.y-.82+.061*x*x);
            teeth=ink(box+.012)*clench*(.55+.45*smoothstep(.002,.018,seam));
          }
          if(roundMouth>0.){
            vec2 o=(p.xy-vec2(0.,.947-.131*gape))/vec2(.107+.107*gape,.131+.102*gape);
            mouth=mix(mouth,ink((length(o)-1.)*.107),roundMouth);
            tongue+=roundMouth*ink((length(o-vec2(0.,-1.08))-.65)*.107);
          }
          if(joy>0. && emphasis>0.){
            tongue=mix(tongue,smoothstep(.13,.17,top-p.y-.086*x*x),emphasis*joy);
            teeth=max(teeth,emphasis*joy*smoothstep(.72,.99,joy)*smoothstep(-.015,.007,p.y-top+.041-.046*x*x));
          }
          vec3 insideMouth=mix(vec3(.202,.066,.047),vec3(1.,.402,.34),clamp(tongue,0.,1.));
          c=mix(c,mix(insideMouth,vec3(1.,.985,.9),teeth),mouth);
        }
      }
      gl_FragColor=vec4(clamp(c,0.,1.),1.);
    }`,
  });
}

export { studioReflection };
