const test=require('node:test');const assert=require('node:assert/strict');
const {parseReply}=require('../src/visuals/replyParser');
const {validateSceneCommand:v}=require('../src/visuals/sceneProtocol');
test('scene commands stay hidden until complete and remain stable',()=>{
const text='Here is the board. [SCENE]{"op":"begin","title":"Pi"}[/SCENE][SCENE]{"op":"part","id":"cpu","shape":"chip"}[/SCENE] The CPU.';
const full=parseReply(text).events;assert.equal(full.length,2);
for(let i=0;i<=text.length;i++){const r=parseReply(text.slice(0,i));assert.ok(!r.speakable.includes('"op"'));r.events.forEach((e,j)=>assert.deepEqual(e,full[j]));}
});
test('rejects malformed commands and clamps expensive parameters',()=>{
assert.equal(v({op:'eval',code:'bad'}),null);assert.equal(v({op:'part',id:'bad',shape:'unknown'}),null);
assert.equal(v({op:'camera',position:[Infinity,0,0]}),null);
assert.equal(v({op:'part',id:'pins',shape:'pins',count:100000}).count,120);
assert.equal(parseReply('[SCENE]{bad}[/SCENE]').events.length,0);
assert.equal(parseReply('[SCENE]{"op":"clear"}',{final:true}).events.length,0);
});
test('supports unrelated objects and edits without resetting',()=>{
for(const shape of ['board','chip','gear','tube','sphere','extrude'])assert.equal(v({op:'part',id:shape,shape}).shape,shape);
assert.deepEqual(v({op:'highlight',id:'cpu'}),{op:'highlight',id:'cpu'});
});
