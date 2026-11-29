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
clearTimeout(timeout);board.shutdown();app.exit(0);
}catch(e){console.error(e);board?.shutdown();app.exit(1);}});
