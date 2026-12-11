/** Keep clean child environments inside the lane's owned temporary directory. */
export function childTempEnv() {
  return Object.fromEntries(['TMPDIR', 'TMP', 'TEMP']
    .filter(key => process.env[key] !== undefined)
    .map(key => [key, process.env[key]]));
}
