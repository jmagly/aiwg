// Model asynchronous discovery children with controllable completion and pipes.
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';

export function discoveryChild({ status = 0, stdout = '{}', stderr = '', error, autoFinish = true } = {}) {
  const child = new EventEmitter();
  child.stdout = new PassThrough();
  child.stderr = new PassThrough();
  child.kill = () => true;
  child.unref = () => {};
  child.finish = () => {
    if (error) child.emit('error', error);
    else {
      child.stdout.end(stdout);
      child.stderr.end(stderr);
      child.emit('close', status);
    }
  };
  if (autoFinish) queueMicrotask(child.finish);
  return child;
}
