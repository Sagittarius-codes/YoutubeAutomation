// ffprobe-static ships no type declarations; v3 needed the same shim.
declare module "ffprobe-static" {
  const ffprobeStatic: { path: string };
  export default ffprobeStatic;
}
