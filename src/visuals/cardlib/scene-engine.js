import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
const caption=document.createElement('div');
caption.style.cssText='font:12px system-ui;color:#525252;padding:4px 0';
caption.textContent='Illustrative model · Drag to rotate · Scroll to zoom · Click a part';
document.body.append(caption);
const renderer=new THREE.WebGLRenderer({antialias:true,powerPreference:'high-performance'});
renderer.setPixelRatio(Math.min(devicePixelRatio,1.5));
renderer.setSize(Math.max(200,document.body.clientWidth),370);
renderer.toneMapping=THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure=1.15;
document.body.append(renderer.domElement);
const scene=new THREE.Scene();scene.background=new THREE.Color('#f4f4f4');
const pmrem=new THREE.PMREMGenerator(renderer);
const room=new RoomEnvironment();const env=pmrem.fromScene(room);scene.environment=env.texture;room.dispose();pmrem.dispose();
const camera=new THREE.PerspectiveCamera(40,1,0.01,5000);camera.position.set(8,7,10);
const controls=new OrbitControls(camera,renderer.domElement);controls.enableDamping=true;
scene.add(new THREE.HemisphereLight(0xffffff,0x475569,2));
const key=new THREE.DirectionalLight(0xffffff,3);key.position.set(5,10,7);scene.add(key);
const parts=new Map();let dirty=3,explode=0,autoFit=true,highlighted=null;
// Viewing direction for auto-fit. Claude's camera commands set the angle; the
// distance is always fitted to the model so no part ends up off screen.
const viewDirection=new THREE.Vector3(1,.85,1.3).normalize();
const status=document.createElement('div');status.style.cssText='font:13px system-ui;padding:6px;min-height:18px';document.body.append(status);
const button=document.createElement('button');button.textContent='Reset view';button.onclick=()=>{viewDirection.set(1,.85,1.3).normalize();autoFit=true;fit();};document.body.append(button);
function material(c){return new THREE.MeshStandardMaterial({color:c.color,metalness:c.metalness,roughness:c.metalness>.4?.3:.58});}
function mesh(g,m,parent,pos=[0,0,0]){const o=new THREE.Mesh(g,m);o.position.fromArray(pos);parent.add(o);return o;}
function dispose(o){o.traverse(n=>{n.geometry?.dispose();if(n.material){for(const m of Array.isArray(n.material)?n.material:[n.material]){m.map?.dispose();m.dispose();}}});}
// Labels: crisp text sized to its content, unaffected by lighting/tone mapping,
// and rescaled in fit() so they stay readable whatever units the model uses.
let labelHeight=.32;
function label(text,group,size){if(!text)return;const font='600 40px "Segoe UI","Nirmala UI",system-ui,sans-serif';const measure=document.createElement('canvas').getContext('2d');measure.font=font;const width=Math.min(1024,Math.ceil(measure.measureText(text).width)+36);const canvas=document.createElement('canvas');canvas.width=width;canvas.height=64;const c=canvas.getContext('2d');c.fillStyle='rgba(15,23,42,.82)';c.beginPath();c.roundRect(0,0,width,64,16);c.fill();c.fillStyle='#ffffff';c.font=font;c.textAlign='center';c.textBaseline='middle';c.fillText(text,width/2,33,width-24);const texture=new THREE.CanvasTexture(canvas);texture.colorSpace=THREE.SRGBColorSpace;const sprite=new THREE.Sprite(new THREE.SpriteMaterial({map:texture,depthTest:false,toneMapped:false}));sprite.renderOrder=10;sprite.userData.labelAspect=width/64;sprite.userData.labelLift=size[1]/2;sizeLabel(sprite);group.add(sprite);}
function sizeLabel(sprite){sprite.scale.set(labelHeight*sprite.userData.labelAspect,labelHeight,1);sprite.position.set(0,sprite.userData.labelLift+labelHeight*.9,0);}
function geometry(c){const [x,y,z]=c.size;switch(c.shape){
case 'sphere':return new THREE.SphereGeometry(.5,28,18);
case 'cylinder':return new THREE.CylinderGeometry(x/2,x/2,y,32);
case 'cone':return new THREE.CylinderGeometry(0,x/2,y,32);
case 'torus':return new THREE.TorusGeometry(x/2,Math.min(y,x/3),12,48);
case 'tube':{const pts=(c.points||[[0,0,0],[0,y,0]]).map(p=>new THREE.Vector3(...p));return new THREE.TubeGeometry(new THREE.CatmullRomCurve3(pts),48,Math.min(x,z)/2,10,false);}
case 'extrude':{const pts=c.points||[[-x/2,0,0],[x/2,0,0],[0,y,0]];const sh=new THREE.Shape();sh.moveTo(pts[0][0],pts[0][1]);pts.slice(1).forEach(p=>sh.lineTo(p[0],p[1]));sh.closePath();return new THREE.ExtrudeGeometry(sh,{depth:z,bevelEnabled:true,bevelSize:.025,bevelThickness:.025,bevelSegments:2,steps:1});}
default:return new THREE.BoxGeometry(x,y,z);}}
function build(c){const g=new THREE.Group();const [x,y,z]=c.size;const m=material(c);
if(c.shape==='pins'){for(let i=0;i<c.count;i++){const col=i%2,row=Math.floor(i/2);mesh(new THREE.BoxGeometry(.07,y,.07),m,g,[(col-.5)*x,(y/2), (row-(Math.ceil(c.count/2)-1)/2)*z/Math.max(1,Math.ceil(c.count/2))]);}}
else if(c.shape==='gear'){mesh(new THREE.CylinderGeometry(x*.4,x*.4,y,40),m,g);for(let i=0;i<c.count;i++){const a=i/c.count*Math.PI*2;const tooth=mesh(new THREE.BoxGeometry(x*.14,y,x*.13),m,g,[Math.cos(a)*x*.43,0,Math.sin(a)*x*.43]);tooth.rotation.y=-a;}}
else {const o=mesh(geometry(c),m,g);if(c.shape==='sphere')o.scale.fromArray(c.size);
if(c.shape==='chip'){const silver=new THREE.MeshStandardMaterial({color:0xb8bec7,metalness:.8,roughness:.3});for(let i=0;i<8;i++)for(const side of [-1,1])mesh(new THREE.BoxGeometry(x*.07,y*.3,z*.18),silver,g,[(i-3.5)*x/9,-y*.25,side*z*.55]);}
if(c.shape==='port'){mesh(new THREE.BoxGeometry(x*.8,y*.65,.015),new THREE.MeshStandardMaterial({color:0x111827}),g,[0,0,z/2+.01]);}
if(c.shape==='board'){const gold=new THREE.MeshStandardMaterial({color:0xc9a44e,metalness:.7,roughness:.35});for(const a of [-1,1])for(const b of [-1,1]){const ring=mesh(new THREE.TorusGeometry(.10,.025,8,20),gold,g,[a*x*.43,y/2+.01,b*z*.4]);ring.rotation.x=Math.PI/2;}const trace=new THREE.MeshStandardMaterial({color:0x65975a,roughness:.7});for(let i=0;i<7;i++)mesh(new THREE.BoxGeometry(x*.7,.004,.012),trace,g,[0,y/2+.008,(i-3)*z/10]);}}
label(c.label,g,c.size);g.userData={command:c};g.rotation.set(...c.rotation.map(v=>v*Math.PI/180));return g;}
function place(){for(const o of parts.values()){const c=o.userData.command;const v=new THREE.Vector3(...c.position);o.position.copy(v).multiplyScalar(1+explode);o.position.y+=explode*(c.size[1]+.25);}dirty=3;}
function fit(){if(!parts.size)return;scene.updateMatrixWorld(true);const box=new THREE.Box3();for(const o of parts.values())o.traverse(n=>{if(n.isMesh)box.expandByObject(n);});const center=box.getCenter(new THREE.Vector3());const size=box.getSize(new THREE.Vector3()).length();labelHeight=Math.max(.05,size*.035);for(const o of parts.values())o.traverse(n=>{if(n.userData.labelAspect)sizeLabel(n);});controls.target.copy(center);camera.position.copy(center).add(viewDirection.clone().multiplyScalar(Math.max(3,size*1.4)));camera.far=Math.max(100,size*10);camera.updateProjectionMatrix();dirty=3;}
function apply(c){if(!c||typeof c.op!=='string')return;
if(c.op==='begin'||c.op==='clear'){viewDirection.set(1,.85,1.3).normalize();for(const p of parts.values()){scene.remove(p);dispose(p);}parts.clear();explode=0;autoFit=true;status.textContent=c.title||'';}
else if(c.op==='part'){if(parts.size>=100&&!parts.has(c.id))return;const old=parts.get(c.id);if(old){scene.remove(old);dispose(old);}const o=build(c);parts.set(c.id,o);scene.add(o);place();if(autoFit)fit();}
else if(c.op==='remove'){const p=parts.get(c.id);if(p){scene.remove(p);dispose(p);parts.delete(c.id);}}
else if(c.op==='camera'){const d=new THREE.Vector3().fromArray(c.position).sub(new THREE.Vector3().fromArray(c.target));if(d.lengthSq()>1e-6)viewDirection.copy(d.normalize());autoFit=true;fit();}
else if(c.op==='explode'){explode=c.amount;place();if(autoFit)fit();}
else if(c.op==='highlight'){for(const [id,o] of parts)o.traverse(n=>{if(n.isMesh&&n.material.emissive)n.material.emissive.set(id===c.id?0x574000:0);});highlighted=c.id;status.textContent=parts.get(c.id)?.userData.command.label||c.id;}
dirty=3;document.title='scene-ready:'+parts.size;}
controls.addEventListener('start',()=>{autoFit=false;});controls.addEventListener('change',()=>{dirty=3;});
const ray=new THREE.Raycaster();renderer.domElement.addEventListener('click',e=>{const r=renderer.domElement.getBoundingClientRect();ray.setFromCamera(new THREE.Vector2((e.clientX-r.left)/r.width*2-1,-(e.clientY-r.top)/r.height*2+1),camera);const hit=ray.intersectObjects([...parts.values()],true).find(h=>h.object.isMesh);if(hit){let o=hit.object;while(o.parent&&!o.userData.command)o=o.parent;if(o.userData.command)apply({op:'highlight',id:o.userData.command.id});}});
new ResizeObserver(()=>{const w=Math.max(200,document.body.clientWidth);renderer.setSize(w,370);camera.aspect=w/370;camera.updateProjectionMatrix();dirty=3;}).observe(document.body);
let previous=0;function tick(t){requestAnimationFrame(tick);if(document.hidden)return;const dt=Math.min(.05,(t-previous)/1000);previous=t;controls.update();let moving=false;for(const o of parts.values()){const spin=o.userData.command.spin;if(spin){o.rotation.y+=dt*spin;moving=true;}}if(dirty>0||moving){renderer.render(scene,camera);dirty--;}}requestAnimationFrame(tick);
window.addEventListener('message',e=>{if(e.source!==parent||e.data?.type!=='scene-command')return;try{apply(e.data.command);}catch(err){status.textContent='Could not draw this component.';console.error(err);}});
parent.postMessage({type:'scene-ready'},'*');
