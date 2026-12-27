import { signal } from "@takazudo/zfb/zudo-react";
import { mountClient } from "@takazudo/zfb/zudo-react/client";
import { mmToNm } from "../../../packages/contracts/index.ts";

const host = document.getElementById("probe")!;
const distance = signal(0);
function Measurement() {
  return <output class="flex gap-control-gap">{distance}</output>;
}
const root = mountClient(<Measurement />, host);
if (!root) throw new Error("Mount failed");
host.addEventListener("measure", () => { distance.value = mmToNm("0.01675"); });
