// One local read, only for words requested on a screen without a readable tree.
// Pass pixels on stdin. No image file, user text in the script or background worker.
import { execFile } from 'node:child_process';

const script = `ObjC.import('Vision')
function run() {
  const data = $.NSFileHandle.fileHandleWithStandardInput.readDataToEndOfFile
  const vision = $.VNImageRequestHandler.alloc.initWithDataOptions(data, $({}))
  const query = $.VNRecognizeTextRequest.alloc.init
  query.usesLanguageCorrection = false
  query.recognitionLanguages = $(['zh-Hans','en-US'])
  query.minimumTextHeight = 0.001
  if (!vision.performRequestsError($([query]), null)) throw Error('No result')
  const lines = ObjC.unwrap(query.results).map(r => {
    const b = r.boundingBox
    return [ObjC.unwrap(r.topCandidates(1).firstObject.string), b.origin.x, 1-b.origin.y-b.size.height, b.size.width,b.size.height]
  })
  return JSON.stringify(lines)
}`;

export const recognize = process.platform !== 'darwin' ? null : (pixels) => new Promise((resolve) => {
  const child = execFile('/usr/bin/osascript', ['-l', 'JavaScript', '-e', script], { timeout: 3000 }, (error, stdout) => {
    if (error) return resolve([]);
    try { resolve(JSON.parse(stdout)); } catch { resolve([]); }
  });
  child.stdin.on('error', () => resolve([]));
  child.stdin.end(pixels);
});
