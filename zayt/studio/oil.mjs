import * as THREE from "three";

export const palettes = { lemon: [244, 207, 70], muted: [237, 206, 89], gold: [255, 203, 31] };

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
      lid: 0,
      pupil: 0,
      heartEyes: 0,
      starEyes: 0,
      glow: 0,
      fillHeight: 0,
      sweep: -2,
      sweepGain: 1,
      drift: 0,
      slices: null,
      chest: 0,
    }).map(([key, value]) => [key, { value }]),
  );
  return new THREE.ShaderMaterial({
    uniforms,
    transparent: true,
    premultipliedAlpha: true,
    vertexShader: `varying vec3 p; varying vec3 n; varying mat3 normals;
    void main(){
      p=position;
      normals=normalMatrix;
      n=normalMatrix*normal;
      gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);
    }`,
    fragmentShader: `precision highp float;
    varying vec3 p; varying vec3 n;
    varying mat3 normals;
    uniform sampler2D slices,reflection; uniform vec3 oil;
    uniform float body,joy,eyeArc,wink,eyeOpen,gaze,eyeY,eyeScale,browHeight,browTilt,browLift,mouthCurve,smile,roundMouth,tremble,blush,highlight,glow,fillHeight,sweep,sweepGain,drift,chest;
    uniform float emphasis,sclera,wet,squeeze,clench,gape,lid,pupil,heartEyes,starEyes;
    float bell(vec2 v){return exp(-dot(v,v));}
    float ink(float distance){float aa=max(fwidth(distance)*.60,.0006);return 1.-smoothstep(-aa,aa,distance);}
    // Trace from the front skin to the far side of the deformed drop. The
    // studio lights are baked into the transparent renders, never the scene.
    const float ior=1.469;
    vec4 section(float y){
      float u=clamp((y-.185)/2.584,0.,1.);
      return texture2D(slices,vec2((.5+511.*u)/512.,.5));
    }
    vec3 exitRay(vec3 inside,out float distance,out float trapped){
      vec3 ray=transpose(normals)*inside;
      float nearT=0., farT=3.7;
      for(int j=0;j<9;j++){
        float t=(nearT+farT)*.5;
        vec3 q=p+t*ray;
        vec4 ring=section(q.y);
        vec2 delta=q.xz-vec2(ring.y,0.);
        if(dot(delta,delta)<ring.x*ring.x)nearT=t;
        else farT=t;
      }
      distance=(nearT+farT)*.5;
      vec3 q=p+ray*distance;
      vec4 ring=section(q.y);
      vec2 radial=normalize(q.xz-vec2(ring.y,0.)+vec2(1.e-6,0.));
      vec3 back=normalize(normals*vec3(radial.x*ring.z,ring.w,radial.y*ring.z));
      float cosI=max(0.,dot(inside,back));
      float k=1.-ior*ior*(1.-cosI*cosI);
      trapped=1.-smoothstep(-.24,.32,k);
      vec3 outDir=ior*inside-(ior*cosI-sqrt(max(k,0.)))*back;
      return mix(outDir,reflect(inside,back),trapped);
    }
    float panel(vec3 r){
      return texture2D(reflection,vec2(atan(r.x,r.z)/6.283185+.5+drift,asin(clamp(r.y,-1.,1.))/3.141593+.5)).r;
    }
    vec3 bubble(vec2 d,float radius){
      vec2 uv=d/radius;
      float disc=ink(length(d)-radius);
      float rim=smoothstep(.54,.95,length(uv));
      return disc*(vec3(.24,.225,.145)*rim+vec3(.68,.57,.31)*bell((uv+vec2(.26,.34))/.43)-vec3(.16,.12,.02)*(1.-rim));
    }
    float sq(float x){return x*x;}
    void main(){
      vec3 normal=normalize(n); float depth=max(normal.z,0.);
      vec3 incident=vec3(0.,0.,-1.);
      vec3 reflected=reflect(incident,normal);
      float env=panel(reflected);
      float facing=max(0.,dot(normal,normalize(vec3(-.54,.78,.47))));
      float fresnel=.036+.964*pow(1.-depth,5.);
      float rim=1.-smoothstep(.06,.31,depth);
      // Short paths look yellow-green. Absorption takes out the blue and
      // warms the thicker belly. Keep a saturated gold window behind the eyes.
      vec3 c=mix(vec3(.48,.42,.018),oil,.30+.70*depth);
      if(body<.5){
        float glaze=bell(vec2((depth-.61)/.064,(normal.y-.04)/.73));
        float wrap=bell(vec2((depth-.4)/.10,normal.y*.86));
        c*=.85+.12*normal.y+.15*facing;
        c=mix(c,vec3(.619,.561,.001),.82*exp(-sq((depth-.345)/.126)));
        c=mix(c,vec3(1.,.77,.067),.75*smoothstep(.55,.95,depth));
        c+=vec3(.17,.15,.075)*glaze;
        c+=vec3(.36,.44,.15)*bell(vec2((normal.x-.43)/.44,(normal.y+.65)/.11));
        c+=vec3(.3,.27,.05)*wrap;
        c=mix(c,vec3(1.,.98,.75),.72*env+.87*bell(vec2((normal.x+.41)/.25,(normal.y-.62)/.17)));
        c=mix(c,vec3(.53,.47,.023),.7*rim);
      } else {
        float distance,trapped;
        vec3 inside=refract(incident,normal,1./ior);
        vec3 outDir=exitRay(inside,distance,trapped);
        vec3 transmission=exp(-vec3(.061,.30,1.77)*distance);
        float horizon=smoothstep(-.60,.44,outDir.y-.24*outDir.x);
        vec3 light=mix(vec3(.73,.82,.32),vec3(1.22,1.13,.88),horizon);
        float coreDepth=smoothstep(.34,1.,depth);
        c=light*transmission*mix(vec3(.83,1.,.66),oil*vec3(1.075,1.45,3.9),coreDepth);
        c=mix(c,vec3(.58,.637,.015),.58*trapped);
        float shoulder=smoothstep(1.42,2.66,p.y);
        float edge=1.-smoothstep(.32,.85,depth);
        c=mix(c,vec3(.29,.483,.001),.48*shoulder+.25*edge);
        c=mix(c,vec3(1.,.841,.05),.34*coreDepth);
        // A grove-coloured strip and the sunlit floor, seen through the rear interface.
        float line=outDir.y-.21*outDir.x+.14*normal.x;
        float arc=exp(-sq((line+.37)/.105));
        float grove=exp(-sq((line+.14)/.21));
        c*=1.-vec3(.19,.10,.06)*grove*(.42+.58*edge);
        c+=vec3(.29,.245,.096)*arc*(.32+.68*edge);
        c+=vec3(.125,.112,.045)*bell(vec2((normal.x+.25)/.48,(normal.y-.13)/.22));
        // Internal return from the base, and a focused band opposite the key.
        float bottom=smoothstep(.1,.87,-normal.y);
        float causticFocus=bell(vec2((outDir.y-.59-.18*outDir.x)/.135,(outDir.x+.42)/.57));
        float crescent=bell(vec2((normal.y+.76-.25*normal.x)/.078,(normal.x-.36)/.59));
        float caustic=clamp(.75*causticFocus+.9*crescent+.36*bottom,0.,1.);
        c=mix(c,vec3(.942,.561,.003),bottom*.72);
        c=mix(c,vec3(1.,.941,.268),caustic*.76);
        c+=vec3(.15,.115,.025)*panel(outDir);
        // A dark meniscus separated from the pale outer reflection.
        float lip=exp(-sq((depth-.325)/.118));
        float thread=exp(-sq((depth-.18)/.074));
        c*=1.-vec3(.59,.59,.42)*lip;
        c=mix(c,vec3(1.,.99,.605),thread*(.51+.37*facing));
        c=mix(c,vec3(.47,.39,.017),.77*rim);
        float streakX=normal.x+.56-.085*normal.y;
        float box=bell(vec2(streakX/.071,(normal.y-.545)/.17))*smoothstep(1.62,1.85,p.y);
        float lobe=bell(vec2(streakX/.29,(normal.y-.54)/.29));
        float fleck=bell(vec2((streakX-.205)/.05,(normal.y-.485)/.052))*smoothstep(1.66,1.83,p.y)*(1.-smoothstep(2.02,2.14,p.y));
        float rimLight=bell(vec2((depth-.48)/.07,(normal.y-.09)/.67));
        c=mix(c,vec3(1.,.997,.765),.54*rimLight);
        c=mix(c,vec3(1.,.994,.755),min(.9,lobe*.42+env*(.67+fresnel)));
        c=mix(c,vec3(1.,1.,.96),.98*smoothstep(.09,.36,box+fleck));
        c=mix(c,vec3(.92,.967,.54),fresnel*(.22+.59*facing));
        float blade=bell(vec2((normal.x-.744+.05*normal.y)/.066,(normal.y-.385)/.41));
        float glintLine=bell(vec2((depth-.585-.05*normal.y)/.032,(normal.y-.32)/.32));
        c=mix(c,vec3(1.,1.,.81),.74*blade+.39*glintLine);
        c=mix(c,vec3(1.,1.,.86),.8*bell(vec2((depth-.28)/.04,(normal.y+.2)/.60)));
        c=mix(c,vec3(1.,.966,.72),.71*bell(vec2((normal.x+.57)/.23,(normal.y+.65)/.06)));
        c=mix(c,vec3(1.,.996,.71),.72*bell(vec2((normal.x-.58)/.26,(normal.y+.58)/.054)));
        // The second reflection curls around the pool of light near the base.
        float arcHeight = normal.y + .79 - .225*normal.x;
        float causticEdge = exp(-sq(arcHeight/.026))*smoothstep(-.34,.59,normal.x);
        c=mix(c,vec3(1.,1.,.88),causticEdge*.89);
        float warmPool = bell(vec2((normal.x+.39)/.45,(normal.y+.57)/.29));
        c=mix(c,vec3(.83,.415,.018),.46*warmPool);
        float shimmer = bell(vec2((normal.x+.64)/.26,(normal.y+.686)/.023));
        c+=vec3(.44,.27,.12)*shimmer;
        c=mix(c,vec3(1.,1.,.84),.74*bell(vec2((normal.x-.656+.16*normal.y)/.026,(normal.y-.56)/.11)));
        // Suspended flecks catch the light below the surface. They stay in object space on a turn.
        vec2 mote=p.xy+vec2(.036*normal.x,.08*drift);
        c+=bubble(mote-vec2(.671,.67),.032)+bubble(mote-vec2(.587,.59),.014);
        c+=bubble(mote-vec2(-.695,1.47),.023)+bubble(mote-vec2(.441,1.906),.019);
        c+=bubble(mote-vec2(-.467,.54),.012)+bubble(mote-vec2(.622,.739),.008);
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
          // Cool the brow just as the eyes widen.
          c*=1.-vec3(.38,.27,.03)*emphasis*smoothstep(1.20,1.89,p.y)*sclera;
          // Reflect two softboxes in the curved iris. The bottom catches the oil's light.
          vec2 cheek=vec2((abs(p.x)-.609)/.199,(p.y-.983)/.125);
          c=mix(c,vec3(1.,.295,.205),min(.94,.34+.42*blush)*bell(cheek/(1.+.26*emphasis)));
          vec2 freckles=vec2(abs(p.x)-.592,p.y-.985);
          float dots=min(length(freckles-vec2(.073,.02))-.024,length(freckles-vec2(-.011,-.011))-.017);
          c=mix(c,vec3(1.,.86,.60),.83*ink(dots));
          // Move the pupil within the socket. A wide eye should retain its white rim.
          float side=sign(p.x);
          float travel=gaze*(1.-.78*sclera)*(1.-.8*wet);
          float spacing=.407-.029*emphasis;
          vec2 eye=vec2(abs(p.x-travel)-spacing,p.y-1.25-.046*emphasis-eyeY);
          float rad=.192*eyeScale*(1.+.036*roundMouth+.562*emphasis+.129*wet);
          float arc=max(eyeArc,step(0.,p.x)*wink);
          float ey=rad*(.115+.885*eyeOpen); vec2 uv=eye/vec2(rad,ey*1.118);
          float eyeMask=ink((length(uv)-1.)*min(rad,ey));
          vec2 socket=uv;
          float wide=clamp(max(sclera,roundMouth+.42*tremble),0.,1.)*(1.-squeeze);
          vec2 offset=vec2(side*(gaze-travel),pupil)/rad;
          offset=clamp(offset,vec2(-.34),vec2(.34));
          uv=(uv-offset)/max(.46,1.-.42*wide);
          vec3 iris=mix(vec3(.132,.06,.049),vec3(.77,.376,.084),smoothstep(.026,1.,-uv.y)*eyeOpen);
          iris=mix(iris,vec3(.088,.043,.048),.96*(1.-smoothstep(.58,.71,length(uv-vec2(0.,.064))))*eyeOpen);
          iris=mix(iris,vec3(.175,.065,.016),smoothstep(.857,.981,length(uv)));
          iris+=vec3(.23,.18,.143)*bell((uv-vec2(-.035,.56))/vec2(.71,.29));
          if(heartEyes>0.){
            vec2 h=vec2(abs(uv.x),uv.y+.05);
            float heart=length(h-vec2(.288,.224))-.349;
            float tip=max(h.x*1.05-h.y-.667,h.y-.16);
            float shape=1.-smoothstep(-.05,.02,min(heart,tip));
            iris=mix(iris,mix(vec3(.32,.04,.08),vec3(1.,.19,.30),shape),heartEyes);
          }
          if(starEyes>0.){
            // A four-point reflection lights up the eyes during a milestone.
            vec2 distance=abs(uv-vec2(0.,.02));
            float star=1.-smoothstep(.89,.99,sqrt(distance.x)+sqrt(distance.y));
            iris=mix(iris,vec3(1.,.88,.21),starEyes*star);
          }
          vec2 glintUV=(p.xy-vec2(sign(p.x)*.407+gaze,1.25+eyeY))/rad;
          glintUV=mix(glintUV,vec2(side*uv.x,uv.y),emphasis);
          float glint=ink(min(length(glintUV-vec2(-.288,.378))-.279,length(glintUV-vec2(.34,-.369))-.115))*smoothstep(.35,.91,eyeOpen);
          glint*=1.-.84*starEyes;
          if(arc>0.){
            float span=.151+.084*emphasis;float x=clamp(eye.x/span,-1.,1.);
            float arcY=(.114+.052*emphasis)*(1.-x*x)-.036;
            float spine=arc*span;
            float along=clamp(eye.x,-spine,spine);
            float endCap=mix(rad,.037+.014*emphasis,arc);
            float halfHeight=mix(ey*1.118,.037+.014*emphasis,arc);
            vec2 lens=vec2((eye.x-along)/endCap,(eye.y-arc*arcY)/halfHeight);
            eyeMask=ink((length(lens)-1.)*min(endCap,halfHeight));
            iris=mix(iris,vec3(.16,.073,.048),arc);
            glint*=1.-arc;
          }
          float openEye=(1.-arc)*smoothstep(.18,.72,eyeOpen);
          float lidEdge=lid*(.49+.34*socket.x);
          float aperture=1.-smoothstep(.97-lidEdge,1.04-lidEdge,socket.y);
          float outline=ink((length(socket)-1.)*min(rad,ey)-.018*emphasis);
          if(wide>0.){
            float mask=eyeMask*openEye*wide*aperture;
            c=mix(c,vec3(.24,.094,.042),outline*wide*openEye*emphasis*aperture);
            c=mix(c,vec3(1.,.975,.91),mask);
            float irisEdge=ink((length(uv)-1.)*min(rad,ey));
            eyeMask*=mix(1.,irisEdge,wide*openEye);
          }
          eyeMask*=mix(1.,aperture,openEye*emphasis);
          if(wet>0.){
            // Broad, luminous waterline and a second reflection from below.
            float pool=smoothstep(.34,.49,-socket.y-.15*socket.x*socket.x);
            iris=mix(iris,vec3(.24,.75,1.),.85*pool*wet);
            iris+=vec3(.38,.45,.49)*wet*exp(-sq((socket.y+.44+.15*socket.x*socket.x)/.082));
            glint=max(glint,wet*ink(length(uv-vec2(.37,.22))-.148)*openEye);
          }
          if(squeeze>0.){
            // A pinched eyelid forms a pair of creases meeting at the nose.
            vec2 tangent=vec2(.399,.18); float t=clamp(dot(vec2(eye.x+.162,abs(eye.y)),tangent)/dot(tangent,tangent),0.,1.);
            float crease=length(vec2(eye.x+.162,abs(eye.y))-t*tangent);
            eyeMask=mix(eyeMask,ink(crease-.066),squeeze);
            iris=mix(iris,vec3(.18,.055,.045),squeeze);
            glint*=1.-squeeze;
          }
          c=mix(c,mix(iris,vec3(1.,.995,.98),clamp(glint*highlight,0.,1.)),eyeMask);
          float bx=(abs(p.x-travel*.35)-.455)/(.128+.12*emphasis);
          float by=1.586+.103*emphasis+browHeight+.04*(1.-bx*bx)-.019*bx+browTilt*bx+browLift*sign(p.x);
          float brow=ink(length(vec2(max(abs(bx)-.78,0.)*.111,p.y-by))-(.028+.026*emphasis)*clamp(1.-.45*abs(bx),.26,1.));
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
      // Retain contrast on dark surfaces while letting the background tint the oil.
      float opacity=1.-(.13+.27*body)*pow(1.-depth,2.)-(.09+.18*body)*exp(-sq((depth-.50)/.135));
      gl_FragColor=vec4(clamp(c,0.,1.)*opacity,opacity);
    }`,
  });
}

export { studioReflection };
