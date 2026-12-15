"use strict";
const fs = require("node:fs");
const vm = require("node:vm");
const assert = require("node:assert/strict");
const controller = fs.readFileSync(__dirname + "/files/net-server-controller.js", "utf8");
const tick = fs.readFileSync(__dirname + "/files/net-tick.js", "utf8");
function extract(text, name) {
  const start = text.indexOf("function " + name + "(");
  assert.ok(start >= 0);
  const open = text.indexOf("{", start);
  let depth = 1, end = open + 1;
  for (; depth && end < text.length; end++) {
    if (text[end] === "{") depth++;
    if (text[end] === "}") depth--;
  }
  return text.slice(start, end);
}
const state = {players:[{id:2}], bodies:[{id:2,px:0,py:0,pz:0}]};
const context = vm.createContext({LOKI_FAR2:225,MAX_PEER_DELTA2:225,id_1:{getById:(a,id)=>a.find(x=>x.id===id)},NET_TARGETS:[],NetCorrectionTargetSchema:{free:()=>{}}});
vm.runInContext(extract(controller,"inspectLokiInput") + ";this.inspect=inspectLokiInput;" + extract(tick,"dropFarPeerTargets") + ";this.drop=dropFarPeerTargets;",context);
const body = (x,id=2)=>({id,px:x,py:0,pz:0,vx:0,vy:0,vz:0});
for (const x of [0,3.63,6.58,14.99,15]) {
  const input={bodies:[body(x)]};
  assert.equal(context.inspect(state,1,input).farPlayers,0);
  assert.equal(input.bodies.length,1);
}
for (const x of [15.01,1000]) {
  const input={bodies:[body(500,1),body(x)]};
  assert.equal(context.inspect(state,1,input).farPlayers,1);
  assert.equal(input.bodies.length,1);
  assert.equal(input.bodies[0].id,1);
}
for (const field of ["px","py","pz","vx","vy","vz"]) {
  for (const bad of [NaN,Infinity,-Infinity]) {
    const b=body(0);b[field]=bad;
    const input={bodies:[b]};context.inspect(state,1,input);
    assert.equal(input.bodies.length,0);
  }
}
context.NET_TARGETS.push({...body(15),authority:false},{...body(15.01),authority:false},{...body(Infinity),authority:false},{...body(999,1),authority:true});
context.drop(state.bodies);
assert.equal(context.NET_TARGETS.length,2);
assert.equal(context.NET_TARGETS[0].px,15);
assert.equal(context.NET_TARGETS[1].id,1);
const handler=controller.slice(controller.indexOf("input: (client, nextInput) =>"),controller.indexOf("join: client =>"));
assert.ok(!/kickSession|addLokiStrike|bannedIP\[/.test(handler));
assert.ok(!controller.includes("function addLokiStrike"));
assert.ok(!controller.includes("fs.appendFileSync(LOKI_BAN"));
console.log("PASS: 15-block boundary, historical false positives, far/invalid packet filtering, own-body preservation, no automatic punishment");
