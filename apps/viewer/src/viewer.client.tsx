import { boot } from "../../../packages/viewer/mount.ts";
import { manual } from "./manual.tsx";

// Only the dedicated, no-project page owns manual file tools and the
// desktop drawing bridge. A project reference never opens the demo.
const reference=document.getElementById("zpg-boot");
if (reference) boot(document.getElementById("viewer")!,reference);
else manual();
