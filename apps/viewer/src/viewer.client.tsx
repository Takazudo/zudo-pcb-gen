import { boot } from "../../../packages/viewer/mount.ts";
import type { Project } from "../../../packages/ui/project.ts";
import { manual } from "./manual.tsx";

// Only the dedicated, no-project page owns manual file tools and the
// desktop drawing bridge. A project reference never opens the demo.
const reference=document.getElementById("zpg-boot");
const command = (name: string) => document.querySelector<HTMLButtonElement>('[data-command="'+name+'"]')!;
const shell = reference ? undefined : manual(command);
if (reference) boot(document.getElementById("viewer")!,reference);

// The desktop builder appends install(open, command("open")) to this entry.
function open(project: Project) {
  shell?.open(project);
}
