const {app,BrowserWindow}=require('electron');
const path=require('path'),assert=require('node:assert/strict'),fs=require('fs');
const {registerCardSchemePrivileges,registerCardProtocol,createBoardController}=require('../src/visuals/boardWindow');
registerCardSchemePrivileges();app.commandLine.appendSwitch('force_high_performance_gpu');
const wait=ms=>new Promise(r=>setTimeout(r,ms));
app.whenReady().then(async()=>{const timeout=setTimeout(()=>app.exit(1),40000);let board;
try{registerCardProtocol();board=createBoardController({settingsFilePath:path.join(app.getPath('temp'),'saras-scenes-test.json'),preloadPath:path.resolve('src/preload.js')});
board.prewarm();await wait(4000);
const t=Date.now();board.sceneCommand({op:'begin',title:'Electronics prototype'});
board.sceneCommand({op:'part',id:'pcb',shape:'board',size:[8,.15,5.6],color:'#286b42',label:'PCB'});
const win=BrowserWindow.getAllWindows()[0];let frame;
for(let i=0;i<100;i++){frame=win.webContents.mainFrame.frames.find(f=>f.url.startsWith('saras-card://scene'));if(frame&&(await frame.executeJavaScript('document.title').catch(()=>false))==='scene-ready:1')break;await wait(100);}
assert.equal(await frame.executeJavaScript('document.title'),'scene-ready:1');const firstMs=Date.now()-t;assert.ok(firstMs<1500,`first component took ${firstMs} ms after pre-loading`);console.log('PASS first component in',firstMs,'ms after pre-loading');
for(const c of [
{op:'part',id:'cpu',shape:'chip',size:[1.7,.2,1.7],position:[0,.25,0],color:'#20242a',label:'CPU'},
{op:'part',id:'usb',shape:'port',size:[1.4,1.2,1.5],position:[3,.7,1.4],color:'#b8bcc3',metalness:.85,label:'USB'},
{op:'part',id:'gpio',shape:'pins',size:[.3,.7,4],position:[-3.4,.1,0],color:'#d6ad45',metalness:.7,count:40,label:'GPIO'},
{op:'highlight',id:'cpu'},{op:'explode',amount:.4}
])board.sceneCommand(c);
await wait(800);assert.equal(await frame.executeJavaScript('document.title'),'scene-ready:4');
assert.match(await frame.executeJavaScript('document.body.innerText'),/CPU/);console.log('PASS incremental parts and highlight');
const original=frame.routingId;board.sceneCommand({op:'camera',position:[8,-8,9],target:[0,0,0]});await wait(250);assert.equal(frame.routingId,original);console.log('PASS follow-up preserved frame');
fs.writeFileSync(path.join(app.getPath('temp'),'saras-scene-pi.png'),(await win.webContents.capturePage()).toPNG());
board.sceneCommand({op:'begin',title:'Water molecule'});
for(const [id,pos,color,size] of [['oxygen',[0,0,0],'#dc4545',1.5],['hydrogen1',[1.4,1,0],'#ededed',.8],['hydrogen2',[-1.4,1,0],'#ededed',.8]])board.sceneCommand({op:'part',id,shape:'sphere',position:pos,color,size:[size,size,size],label:id});
board.sceneCommand({op:'part',id:'bond',shape:'tube',points:[[0,0,0],[1.4,1,0]],size:[.15,1,.15],color:'#778899'});
await wait(1500);frame=win.webContents.mainFrame.frames.find(f=>f.url.startsWith('saras-card://scene'));
assert.equal(await frame.executeJavaScript('document.title'),'scene-ready:4');console.log('PASS unrelated molecule replaced scene');
fs.writeFileSync(path.join(app.getPath('temp'),'saras-scene-molecule.png'),(await win.webContents.capturePage()).toPNG());
for (const follow of [true, false]) {
  board.sceneCommand({op: 'begin', title: 'Rocket launch'});
  board.sceneCommand({op: 'part', id: 'pad', shape: 'box', size: [5, .2, 5], label: 'Pad'});
  board.sceneCommand({
    op: 'part', id: 'rocket-body', shape: 'cylinder', size: [1, 4, 1],
    position: [0, 2, 0], group: 'rocket', label: 'Rocket'
  });
  await wait(900);
  board.sceneCommand({op: 'animate', target: 'rocket', move: [20, 80, 0], duration: 1.5, follow});
  if (follow) {
    await wait(240);
    await frame.executeJavaScript(`(() => {
      const canvas = document.querySelector('canvas');
      for (const deltaY of [-220, 340, -700]) {
        canvas.dispatchEvent(new WheelEvent('wheel', {deltaY, cancelable: true, clientX: 100, clientY: 100}));
      }
    })()`);
    win.webContents.setZoomFactor(1.25);
  }
  for (const delay of [280, 450, 750]) {
    await wait(delay);
    const anchors = await frame.executeJavaScript(`Array.from(document.querySelectorAll('svg circle'), dot => {
      const {width, height} = dot.ownerSVGElement.getBoundingClientRect();
      const x = Number(dot.getAttribute('cx'));
      const y = Number(dot.getAttribute('cy'));
      return dot.style.display !== 'none' && x > 0 && x < width && y > 0 && y < height;
    })`);
    assert.equal(anchors.length, 2);
    assert.equal(anchors[1], true, 'rocket stays visible during and after travel');
    if (!follow) assert.equal(anchors[0], true, 'wide framing keeps the pad visible too');
  }
  if (follow) win.webContents.setZoomFactor(1);
  console.log(follow ? 'PASS launch camera tracks the rocket through scroll and page zoom' : 'PASS automatic framing keeps the pad and rocket visible');
}
board.sceneCommand({op: 'begin', title: 'Long ramp side view'});
board.sceneCommand({op: 'part', id: 'ramp', shape: 'box', size: [24, .3, 2], label: 'Ramp'});
for (const x of [-12, 12]) {
  board.sceneCommand({op: 'part', id: x < 0 ? 'start' : 'end', shape: 'sphere',
    position: [x, .5, 0], size: [.4, .4, .4], label: String(x)});
}
board.sceneCommand({op: 'camera', position: [0, 0, 1], target: [0, 0, 0]});
win.setSize(840, 650);
await wait(1000);
const viewport = await frame.executeJavaScript(`(() => {
  const canvas = document.querySelector('canvas');
  const svg = document.querySelector('svg');
  const {width, height} = svg.getBoundingClientRect();
  const dots = Array.from(svg.querySelectorAll('circle'));
  return {
    canvasSize: [canvas.getBoundingClientRect().width, canvas.getBoundingClientRect().height], svgSize: [width, height],
    span: (Number(dots[2].getAttribute('cx')) - Number(dots[1].getAttribute('cx'))) / width,
  };
})()`);
assert.deepEqual(viewport.canvasSize, viewport.svgSize, 'rendered canvas and label viewport match after resize');
assert.ok(viewport.span > .65 && viewport.span < .9, 'long ramp uses the available width while keeping some padding');
console.log('PASS wide viewport frames a long ramp without excess zoom-out');
board.sceneCommand({op: 'begin', title: 'Wiring close-up'});
board.sceneCommand({op: 'part', id: 'board', shape: 'board', size: [12, .2, 8], label: 'Board'});
board.sceneCommand({op: 'part', id: 'yellow', shape: 'tube', points: [[-1, .4, 0], [0, 1, 0], [1, .4, 0]],
  radius: .06, color: '#eab308', label: 'Yellow wire', endpointLabels: ['Board A signal', 'Board B signal']});
board.sceneCommand({op: 'part', id: 'blue', shape: 'tube', points: [[-1, .4, 1], [1, .4, 1]],
  radius: .06, color: '#2563eb', label: 'Blue wire'});
const visibleTags = () => frame.executeJavaScript("Array.from(document.querySelectorAll('.tag:not(.hidden)'), tag => tag.textContent)");
await wait(800);
assert.deepEqual(await visibleTags(), ['Board', 'Yellow wire', 'Blue wire']);
board.sceneCommand({op: 'focus', id: 'yellow'});
await wait(900);
assert.deepEqual(await visibleTags(), ['Board A signal', 'Board B signal']);
const endpointDots = await frame.executeJavaScript(`Array.from(document.querySelectorAll('svg circle'))
  .filter(dot => dot.style.display !== 'none').map(dot => [Number(dot.getAttribute('cx')), Number(dot.getAttribute('cy'))])`);
assert.equal(endpointDots.length, 2);
assert.ok(Math.hypot(endpointDots[0][0] - endpointDots[1][0], endpointDots[0][1] - endpointDots[1][1]) > 100);
await frame.executeJavaScript("Array.from(document.querySelectorAll('button')).find(button => button.textContent === 'Reset view').click()");
await wait(800);
assert.deepEqual(await visibleTags(), ['Board', 'Yellow wire', 'Blue wire']);
console.log('PASS wire focus reveals two distinct endpoints and Reset view restores the overview');
board.sceneCommand({op: 'begin', title: 'Dense microscope callouts'});
board.sceneCommand({op: 'part', id: 'body', shape: 'box', size: [1, 6, 1]});
for (let i = 0; i < 10; i += 1) {
  board.sceneCommand({op: 'part', id: 'detail-' + i, shape: 'sphere',
    position: [0, i / 4 - 1, .65], size: [.25, .25, .25], label: 'Microscope detail ' + i});
}
await wait(900);
const labels = await frame.executeJavaScript(`Array.from(document.querySelectorAll('.tag:not(.hidden)'), (tag) => {
  const {left, right, top, bottom} = tag.getBoundingClientRect();
  return {left, right, top, bottom};
})`);
assert.ok(labels.length >= 6, 'use the available space for dense callouts');
for (const [i, a] of labels.entries()) for (const b of labels.slice(i + 1)) {
  assert.ok(a.right <= b.left || a.left >= b.right || a.bottom <= b.top || a.top >= b.bottom);
}
console.log('PASS dense 3D callouts do not overlap');
clearTimeout(timeout);board.shutdown();app.exit(0);
}catch(e){console.error(e);board?.shutdown();app.exit(1);}});
