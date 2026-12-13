import test from 'node:test';
import assert from 'node:assert/strict';
import { guidedRow, steadyLens, type CaptureShotContext } from '../src/lib/capture-guide.ts';
import { CAPTURE_GUIDE, CAPTURE_VIEWS, CAPTURE_STEPS, RECOMMENDED_CAPTURE_IMAGES, captureTurnStep, captureStepId, captureAlignment, retakeAlignment, capturePitchReady, captureTargetPitch, normalizeHeading, rearCameraHeading, rearCameraPitch, shortestTurn } from '../src/lib/capture-guide.ts';

test('guided directions stay anchored across north and ignore duplicates and off-row shots', () => {
  const shot = (heading: number, pitch = 0): CaptureShotContext => ({ view: 'around', phase: 'ring', heading, pitch });
  const shots = [shot(350), shot(39), shot(40), shot(80, 30), shot(125)];
  const row = guidedRow('around', 'ring', shots)!;
  assert.equal(row.target, 80);
  assert.equal(row.reached.filter(Boolean).length, 3);
  assert.equal(captureAlignment('around', 'ring', 0, 84, null, row.target).ready, true);
  assert.equal(guidedRow('around', 'ring', [...shots, shot(79)])?.target, 170);
  const closed = guidedRow('around', 'ring', Array.from({length: 8}, (_, i) => shot(350 + i * 45)))!;
  assert.equal(closed.next, -1);
  assert.equal(closed.target, null);
});

test('tilted rows start on the wall reference and poles have no bearing targets', () => {
  const shots: CaptureShotContext[] = [{view: 'around', phase: 'ring', heading: 355, pitch: 1}];
  assert.equal(guidedRow('top', 'bridge', shots)?.target, 355);
  shots.push({ view: 'top', phase: 'bridge', heading: 358, pitch: 32 });
  assert.equal(guidedRow('top', 'bridge', shots)?.target, 40);
  assert.equal(guidedRow('top', 'ring', shots)?.target, 355);
  assert.equal(guidedRow('top', 'pole', shots), null);
  assert.equal(guidedRow('around', 'ring', []), null);
});

test('steady indicator requires continuous readings and handles wraparound and poles', () => {
  const samples = [359, 0, .2, 0].map((heading, i) => ({ heading, pitch: 0, time: i * 100, absoluteHeading: false }));
  assert.equal(steadyLens(samples, false), true);
  assert.equal(steadyLens(samples.slice(1), false), false);
  assert.equal(steadyLens([samples[0], samples[3]], false), false);
  assert.equal(steadyLens([...samples, { ...samples[3], time: 400, heading: 5 }], false), false);
  assert.equal(steadyLens(samples.map(s => ({ ...s, pitch: 90, heading: null })), true), true);
  assert.equal(steadyLens(samples.map(s => ({ ...s, heading: null })), false), false);
});

test('the recommended capture plan connects each pole through tilted rows', () => {
  assert.equal(RECOMMENDED_CAPTURE_IMAGES, 38);
  assert.deepEqual(CAPTURE_STEPS.map(step => step.target), [8, 8, 6, 1, 8, 6, 1]);
  assert.deepEqual(CAPTURE_STEPS.map(step => captureTurnStep(step.view, step.phase)), [45, 45, 60, null, 45, 60, null]);
  assert.deepEqual(CAPTURE_STEPS.map(step => captureTargetPitch(step.view, step.phase)), [0, 30, 60, 90, -30, -60, -90]);
  assert.equal(new Set(CAPTURE_STEPS.map(step => step.id)).size, 7);
  for (const step of CAPTURE_STEPS) assert.equal(captureStepId(step.view, step.phase), step.id);
  assert.equal(captureStepId('around', 'bridge'), 'around:ring');
});

test('all three capture modes give overlap guidance', () => {
  assert.deepEqual(CAPTURE_VIEWS, ['around', 'top', 'bottom']);
  for (const view of CAPTURE_VIEWS) assert.match(CAPTURE_GUIDE[view].direction, /30–50% overlap/);
});

test('rear camera tilt works in portrait and both landscape orientations', () => {
  assert.ok(Math.abs(rearCameraPitch(90, 0)!) < 1e-6);
  assert.ok(Math.abs(rearCameraPitch(0, 90)!) < 1e-6);
  assert.ok(Math.abs(rearCameraPitch(0, -90)!) < 1e-6);
  assert.equal(rearCameraPitch(180, 0), 90); // rear lens up
  assert.equal(rearCameraPitch(0, 0), -90); // rear lens down
  assert.ok(Math.abs(rearCameraPitch(150, 0)! - 60) < 1e-6);
  assert.ok(Math.abs(rearCameraPitch(30, 0)! + 60) < 1e-6);
});

test('missing or invalid motion data never reports a ready tilt', () => {
  assert.equal(rearCameraPitch(null, 0), null);
  assert.equal(rearCameraPitch(0, null), null);
  assert.equal(rearCameraPitch(NaN, 0), null);
});

test('lens heading agrees for equivalent portrait and landscape poses', () => {
  const almostNorth = (heading: number | null) => {
    assert.notEqual(heading, null);
    assert.ok(Math.abs(shortestTurn(heading!, 0)) < 1e-6);
  };
  almostNorth(rearCameraHeading(0, 90, 0));
  almostNorth(rearCameraHeading(90, 0, -90));
  almostNorth(rearCameraHeading(270, 0, 90));
  assert.equal(rearCameraHeading(0, 0, 90), 270);
  assert.equal(rearCameraHeading(0, 0, -90), 90);
});

test('missing sensor data and vertical lens directions have no usable heading', () => {
  assert.equal(rearCameraHeading(null, 90, 0), null);
  assert.equal(rearCameraHeading(NaN, 90, 0), null);
  assert.equal(rearCameraHeading(0, null, 0), null);
  assert.equal(rearCameraHeading(0, 0, 0), null);
  assert.equal(rearCameraHeading(0, 180, 0), null);
});

test('turns take the short route through north', () => {
  assert.equal(normalizeHeading(-10), 350);
  assert.equal(shortestTurn(355, 25), 30);
  assert.equal(shortestTurn(25, 355), -30);
});

test('ready guidance requires a measured tilt matching the selected view', () => {
  for (const view of CAPTURE_VIEWS) {
    assert.equal(capturePitchReady(view, null), false);
    assert.equal(capturePitchReady(view, NaN), false);
  }
  assert.equal(capturePitchReady('around', 4), true);
  assert.equal(captureAlignment('around', 'ring', 0, 35, 350).ready, true);
  assert.equal(captureAlignment('around', 'ring', 0, 20, 350).ready, false);
  assert.equal(capturePitchReady('around', 8), false);
  assert.equal(capturePitchReady('around', 20), false);
  assert.equal(capturePitchReady('top', 0), false);
  assert.equal(capturePitchReady('top', 30), true);
  assert.equal(capturePitchReady('top', 45), false);
  assert.equal(capturePitchReady('bottom', 45), false);
  assert.equal(capturePitchReady('bottom', -30), true);
});

test('ceiling and floor rings guide both tilt and the next turn', () => {
  for (const [view, tilt] of [['top', 60], ['bottom', -60]] as const) {
    const next = captureAlignment(view, 'ring', tilt, 350, 350);
    assert.equal(next.turn, 60);
    assert.equal(next.direction, 'right');
    assert.equal(next.ready, false);
    assert.match(next.message, /Turn right 60°/);
    assert.equal(captureAlignment(view, 'ring', tilt, 50, 350).ready, true);
    assert.equal(captureAlignment(view, 'ring', tilt, 65, 350).direction, 'left');
    assert.equal(captureAlignment(view, 'ring', 0, 20, 350).direction, view === 'top' ? 'up' : 'down');
    assert.equal(captureAlignment(view, 'ring', tilt, null, 350).ready, false);
    assert.equal(captureAlignment(view, 'ring', null, 20, 350).ready, false);
  }
});

test('vertical rows bridge the scene in steps no larger than thirty degrees', () => {
  for (const view of ['top', 'bottom'] as const) {
    const targets = [0, ...(['bridge', 'ring', 'pole'] as const).map(phase => captureTargetPitch(view, phase))];
    assert.deepEqual(targets.map(Math.abs), [0, 30, 60, 90]);
    for (let index = 1; index < targets.length; index++) assert.ok(Math.abs(targets[index] - targets[index - 1]) <= 30);
    const bridge = captureAlignment(view, 'bridge', targets[1], 45, 0);
    assert.equal(bridge.ready, true);
  }
});

test('overhead and directly below use vertical targets without a heading', () => {
  const up = captureAlignment('top', 'pole', 90, null, 100);
  const down = captureAlignment('bottom', 'pole', -90, null, 100);
  assert.equal(up.targetPitch, 90);
  assert.equal(down.targetPitch, -90);
  assert.equal(up.ready, true);
  assert.equal(down.ready, true);
  assert.equal(up.turn, null);
  assert.equal(down.turn, null);
  assert.equal(captureAlignment('top', 'pole', 45, null, null).direction, 'up');
  assert.equal(captureAlignment('bottom', 'pole', -45, null, null).direction, 'down');
  assert.equal(capturePitchReady('top', 90), false);
  assert.equal(capturePitchReady('bottom', -90), false);
  assert.equal(capturePitchReady('top', NaN, 'pole'), false);
  assert.equal(capturePitchReady('bottom', -100, 'pole'), false);
});


test('retakes target the saved heading rather than advancing another thirty degrees', () => {
  const target = { view: 'top', phase: 'ring', pitch: 58, heading: 5, absoluteHeading: true } as const;
  const aim = retakeAlignment('top', 'ring', 58, 355, target, true);
  assert.equal(aim.targetPitch, 58);
  assert.equal(aim.turn, 10);
  assert.equal(aim.direction, 'right');
  assert.equal(aim.ready, false);
  assert.equal(retakeAlignment('top', 'ring', 58, 5, target, true).ready, true);
  assert.equal(retakeAlignment('top', 'ring', 58, 35, target, true).direction, 'left');
});

test('retakes never compare relative headings across reopened camera sessions', () => {
  const target = { view: 'around', phase: 'ring', pitch: 2, heading: 50 } as const;
  for (const absolute of [false, true]) {
    const aim = retakeAlignment('around', 'ring', 2, 50, target, absolute);
    assert.equal(aim.turn, null);
    assert.equal(aim.ready, false);
    assert.match(aim.message, /visually/);
  }
  assert.equal(retakeAlignment('around', 'ring', 2, 50, { ...target, absoluteHeading: true }, false).ready, false);
});

test('retakes handle missing metadata and vertical views without inventing a heading', () => {
  assert.equal(retakeAlignment('bottom', 'ring', -60, null).targetPitch, -60);
  assert.equal(retakeAlignment('bottom', 'pole', -90, null).ready, true);
  assert.equal(retakeAlignment('top', 'pole', 90, null).ready, true);
  assert.equal(retakeAlignment('top', 'pole', null, null).ready, false);
  assert.equal(retakeAlignment('top', 'ring', 0, 5, {view:'top',phase:'ring',pitch:NaN,heading:NaN,absoluteHeading:true}, true).targetPitch, 60);
});
