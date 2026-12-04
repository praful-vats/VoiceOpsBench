import { savedQuestion } from './live-cases.js';
import { apiUrl, callConnectTimeoutMs, healthTimeoutMs, voiceSocketUrl } from './config.js';

const $ = (id) => document.getElementById(id);
const describe = {
  speech_started: () => 'Caller speech detected',
  speech_unrecognized: () => 'Speech could not be transcribed',
  model_started: () => 'Model request started',
  model_first_phrase: (entry) => 'First model phrase in ' + entry.duration_ms + ' ms',
  synthesis_started: (entry) => entry.engine + ' synthesis started',
  synthesis_ready: (entry) => entry.engine + ' produced audio in ' + entry.duration_ms + ' ms',
  fault_armed: () => 'Primary timeout armed for next reply',
  primary_failed: (entry) => (entry.injected ? 'Injected ' : '') + 'Piper ' + entry.reason + ' · switching to eSpeak NG',
  browser_playback: (entry) => 'Browser started reply playback · ' + entry.first_audio_ms + ' ms',
  playback_finished: () => 'Reply playback finished',
  interrupted: () => 'Caller interrupted the reply',
  response_failed: () => 'Reply failed',
};

let ready = false;
let connection = null;
let latest = null;
let saved = null;
let report = null;
let replayResults = [];

function controls() {
  $('start').disabled = !ready || Boolean(connection);
  $('start').hidden = Boolean(connection);
  $('end').hidden = !connection;
  $('fault').disabled = !connection?.callId || connection.armed || connection.replay;
  $('save').disabled = !latest;
  $('replay').disabled = !saved || !ready || Boolean(connection);
  $('replay-fault').disabled = $('replay').disabled;
  $('forget').hidden = !saved;
  $('export').disabled = !report?.call_id;
}

async function refresh() {
  try {
    const response = await fetch(apiUrl('/live/health'), { signal: AbortSignal.timeout(healthTimeoutMs) });
    ready = response.ok && (await response.json()).ready === true;
  } catch {
    ready = false;
  }
  $('availability').dataset.ready = String(ready);
  $('availability').textContent = ready ? 'Engines ready' : 'Engines unavailable';
  controls();
}

function log(entry) {
  if (report.events.length < 1000) report.events.push(entry);
  const format = describe[entry.event];
  if (!format) return;
  const row = document.createElement('li');
  if (['primary_failed', 'response_failed'].includes(entry.event)) row.dataset.fault = '';
  const when = document.createElement('time');
  when.textContent = '+' + entry.at_ms + ' ms';
  row.append(when, document.createTextNode(format(entry)));
  const list = $('events');
  list.append(row);
  if (list.childElementCount > 80) list.firstElementChild.remove();
  list.scrollTop = list.scrollHeight;
}

function bubble(key, side, text) {
  const transcript = $('conversation');
  let row = $(key);
  if (!row) {
    row = document.createElement('article');
    row.id = key;
    row.className = 'turn';
    row.dataset.side = side;
    const name = document.createElement('strong');
    name.textContent = side === 'caller' ? 'You' : 'Agent';
    row.append(name, document.createElement('p'), document.createElement('small'));
    transcript.append(row);
  }
  row.querySelector('p').textContent = text;
  transcript.scrollTop = transcript.scrollHeight;
  return row;
}

function end(current, message) {
  if (connection !== current) return;
  connection = null;
  clearInterval(current.timer);
  clearTimeout(current.deadline);
  current.socket?.close();
  current.stream?.getTracks().forEach((track) => track.stop());
  if (current.context?.state !== 'closed') current.context?.close().catch(() => {});
  if (current.replay && current.callId && !current.resultSaved) {
    finishComparison(current, current.engine, current.audioMs, 'Incomplete');
  }
  $('call-state').textContent = message;
  if (current.callId) $('call-id').textContent = 'Ended · ' + current.callId;
  controls();
}

function send(current, value) {
  if (current.socket?.readyState === WebSocket.OPEN) {
    current.socket.send(JSON.stringify(value));
  }
}

function sendFrame(current, buffer, time) {
  if (connection !== current || current.socket?.readyState !== WebSocket.OPEN) return;
  if (current.socket.bufferedAmount > 64_000) {
    end(current, 'The audio connection fell behind. Start a new call to try again.');
    return;
  }
  const index = ++current.sequence;
  current.frames[index % current.frames.length] = { index, buffer, time };
  current.socket.send(buffer);
}

function playback(current, event) {
  if (connection !== current) return;
  const { turn, type, time } = event;
  if (type === 'input') {
    if (!current.replay && current.callId) sendFrame(current, event.buffer, time);
  } else if (type === 'played' && current.speechEnds.has(turn)) {
    // Both timestamps use the same AudioContext clock.
    const firstAudio = Math.round((time - current.speechEnds.get(turn)) * 1000);
    if (firstAudio >= 0) {
      current.audioMs = firstAudio;
      $('latency').textContent = firstAudio + ' ms';
      send(current, { type: 'played', turn, first_audio_ms: firstAudio });
    }
  } else if (type === 'finished') {
    send(current, { type: 'finished', turn });
  }
}

function finishComparison(current, engine, audio, outcome) {
  current.resultSaved = true;
  if (current.case !== saved) return;
  const result = { fault: current.replayFault, engine, audio, outcome };
  replayResults = [...replayResults.filter((row) => row.fault !== result.fault), result];
  drawComparison();
}

function drawComparison() {
  const table = $('comparison');
  table.hidden = !replayResults.length;
  const rows = replayResults.map(({ fault, engine, audio, outcome }) => {
    const row = document.createElement('tr');
    for (const value of [fault ? 'Primary timeout' : 'Normal', engine ?? '—',
      audio == null ? '—' : audio + ' ms', outcome]) {
      const cell = document.createElement('td');
      cell.textContent = value;
      row.append(cell);
    }
    return row;
  });
  table.tBodies[0].replaceChildren(...rows);
}

function receive(current, message) {
  if (connection !== current) return;
  if (message.data instanceof ArrayBuffer) {
    if (current.audioTurn === null) return;
    const item = { type: 'output', turn: current.audioTurn, samples: new Int16Array(message.data) };
    current.audioTurn = null;
    current.node.port.postMessage(item, [message.data]);
    return;
  }
  const entry = JSON.parse(message.data);
  const { event, turn, text, engine } = entry;
  if (event === 'audio') {
    current.audioTurn = turn;
    return;
  }
  if (event !== 'partial') log(entry);
  switch (event) {
    case 'ready':
      current.callId = entry.call_id;
      report.call_id = entry.call_id;
      $('call-id').textContent = entry.call_id;
      $('call-state').textContent = current.replay ? 'Replaying saved audio…' : 'Listening';
      if (current.replay) {
        if (current.replayFault) send(current, { type: 'fault' });
        replay(current);
      } else {
        current.node.port.postMessage({ type: 'capture', enabled: true });
      }
      controls();
      break;
    case 'speech_started':
      $('empty').hidden = true;
      $('call-state').textContent = 'Listening';
      break;
    case 'partial':
      bubble('partial', 'caller', text);
      break;
    case 'user_turn': {
      $('partial')?.remove();
      bubble('caller-' + turn, 'caller', text);
      current.audioMs = null;
      current.engine = null;
      $('latency').textContent = '—';
      $('engine').textContent = '—';
      $('call-state').textContent = 'Preparing reply…';
      const slice = [];
      for (let index = entry.start_frame; index <= entry.end_frame; index++) {
        const frame = current.frames[index % current.frames.length];
        if (frame?.index === index) slice.push(frame);
      }
      if (slice.length && slice.at(-1).index === entry.end_frame) {
        current.speechEnds.set(turn, slice.at(-1).time);
        while (current.speechEnds.size > 10) current.speechEnds.delete(current.speechEnds.keys().next().value);
        if (!current.replay && slice.length === entry.end_frame - entry.start_frame + 1) {
          latest = { frames: slice.map(({ buffer }) => buffer), text };
          controls();
        }
      }
      break;
    }
    case 'speech_unrecognized':
      $('partial')?.remove();
      $('call-state').textContent = 'Speech was unclear. Try saying it again.';
      if (current.replay) end(current, 'The saved question could not be transcribed.');
      break;
    case 'assistant_text':
      bubble('assistant-' + turn, 'agent', text);
      break;
    case 'synthesis_ready':
      current.engine = engine;
      $('engine').textContent = engine;
      $('call-state').textContent = 'Speaking';
      break;
    case 'interrupted':
    case 'response_failed': {
      current.node.port.postMessage({ type: 'reset' });
      const row = $('assistant-' + turn);
      if (row) row.querySelector('small').textContent = event === 'interrupted' ? 'Interrupted' : 'Incomplete';
      if (event === 'response_failed') {
        $('call-state').textContent = 'Reply failed. You can speak again.';
        if (current.replay) {
          finishComparison(current, current.engine, current.audioMs, 'Failed');
          end(current, 'The reply failed during replay.');
        }
      }
      break;
    }
    case 'response_done':
      current.node.port.postMessage({ type: 'done', turn });
      break;
    case 'playback_finished':
      $('completed').textContent = ++current.completed;
      $('call-state').textContent = 'Listening';
      if (current.replay) {
        finishComparison(current, current.engine, current.audioMs, 'Complete');
        end(current, 'Saved question replay finished.');
      }
      break;
    case 'fault_armed':
      current.armed = true;
      controls();
      break;
    case 'fault_consumed':
      current.armed = false;
      controls();
      break;
  }
}

function resetView() {
  $('conversation').querySelectorAll('.turn').forEach((row) => row.remove());
  $('empty').hidden = false;
  $('events').replaceChildren();
  for (const id of ['latency', 'engine']) $(id).textContent = '—';
  $('completed').textContent = '0';
  $('call-id').textContent = 'Connecting…';
  $('call-state').textContent = 'Connecting…';
}

function replay(current) {
  const frames = current.case.frames;
  let index = 0;
  const quiet = new ArrayBuffer(640);
  current.timer = setInterval(() => {
    sendFrame(current, frames[index] ?? quiet, current.context.currentTime);
    if (++index >= frames.length + 40) clearInterval(current.timer);
  }, 20);
}

async function start(replaying = false, replayFault = false) {
  if (!ready || connection) return;
  const current = { replay: replaying, case: replaying ? saved : null, replayFault, frames: Array(1200),
    speechEnds: new Map(), sequence: 0, completed: 0, audioTurn: null };
  connection = current;
  latest = null;
  report = { schema: 1, mode: replaying ? 'saved_audio' : 'live_microphone', events: [] };
  resetView();
  controls();
  try {
    current.context = new AudioContext({ sampleRate: 16000 });
    if (current.context.sampleRate !== 16000) throw new Error('This browser could not open a 16 kHz audio stream.');
    await current.context.resume();
    if (!replaying) {
      current.stream = await navigator.mediaDevices.getUserMedia({
        audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true },
      });
      if (connection !== current) {
        current.stream.getTracks().forEach((track) => track.stop());
        return;
      }
    }
    await current.context.audioWorklet.addModule(new URL('./voice-worklet.js', import.meta.url));
    if (connection !== current) return;
    current.node = new AudioWorkletNode(current.context, 'voice-line', { outputChannelCount: [1] });
    current.node.port.onmessage = ({ data }) => playback(current, data);
    current.node.connect(current.context.destination);
    if (current.stream) current.context.createMediaStreamSource(current.stream).connect(current.node);
    const socket = current.socket = new WebSocket(voiceSocketUrl());
    socket.binaryType = 'arraybuffer';
    socket.addEventListener('message', (message) => receive(current, message));
    socket.addEventListener('close', ({ reason }) => {
      end(current, reason || (current.callId ? 'Call disconnected.' : 'The voice line could not connect. Try again.'));
    });
    current.deadline = setTimeout(() => end(current, 'The voice line did not start in time.'), callConnectTimeoutMs);
    socket.addEventListener('message', () => {
      if (current.callId) clearTimeout(current.deadline);
    });
  } catch (error) {
    const message = error.name === 'NotAllowedError' ? 'Allow microphone access to start a call.' :
      'Could not open browser audio. Check your microphone and browser audio settings.';
    end(current, message);
  }
}

$('start').onclick = () => start();
$('end').onclick = () => end(connection, 'Call ended.');
$('fault').onclick = () => send(connection, { type: 'fault' });
$('replay').onclick = () => start(true);
$('replay-fault').onclick = () => start(true, true);
$('export').onclick = () => {
  const url = URL.createObjectURL(new Blob([JSON.stringify(report, null, 2)], { type: 'application/json' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = 'line-test-' + report.call_id + '.json';
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
};
$('save').onclick = async () => {
  if (!latest) return;
  const question = latest;
  try {
    await savedQuestion('put', question);
    saved = question;
    replayResults = [];
    drawComparison();
    $('case-status').textContent = 'Saved in this browser · ' + saved.text;
  } catch {
    $('case-status').textContent = 'This browser could not save the question.';
  }
  controls();
};
$('forget').onclick = async () => {
  try {
    await savedQuestion('delete');
    saved = null;
    replayResults = [];
    drawComparison();
    $('case-status').textContent = 'Saved question removed.';
  } catch {
    $('case-status').textContent = 'This browser could not remove the saved question.';
  }
  controls();
};
savedQuestion('get').then((question) => {
  saved = question;
  if (saved) $('case-status').textContent = 'Saved in this browser · ' + saved.text;
  controls();
}).catch(() => {
  $('case-status').textContent = 'Saved audio storage is unavailable in this browser.';
});
refresh();
setInterval(refresh, 5000);
