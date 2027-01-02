/**
 * Pure project entry point. See docs/project-format.md and the standalone
 * Node recipes divider() and twoBoard() in examples.ts. No host IO here.
 */
import { projectId, request, type Snapshot } from "../contracts/index.ts";
import { checkFootprints } from "../compiler/footprints.ts";
import { compileCircuit } from "../compiler/index.ts";
import { generateBoard } from "../board-generator/index.ts";
import { accept, at, encode, freeze, lookup, ProjectError } from "./check.ts";
import { compose, projectBoard } from "./compose.ts";
import { physical } from "./physical.ts";
import type { Project } from "./read.ts";
import { derive, presentation } from "./view.ts";
export { readProject, type Project } from "./read.ts";
export { ProjectError } from "./check.ts";
export { worldPoint, type Transform, type Assembly, type Vector } from "./assembly.ts";
export type { View, ViewV1, ViewV2 } from "./view.ts";
export { readView } from "./validate.ts";

async function build(project: Project) {
  const { revision, origins, links, assembly } = project;
  const local = (id: string) => request(projectId(id), revision.epoch, revision.sequence);
  const logical = compose(project);
  const boards = [];
  for (const board of project.boards) {
    boards.push(await at(board.source, async () => {
      const projection = projectBoard(project, logical, board);
      const result = await generateBoard(local(board.id), projection.circuit, projection.layout);
      const generation = accept(result, board.source).data;
      const evidence = await physical(project, board.id, generation, projection.reverse, logical.parts);
      return { id: board.id, projection, generation, ...evidence };
    }));
  }
  const unassigned = [];
  const logicalOnly = [];
  for (const block of project.blocks) {
    if (!logical.parts.some(p => !p.board && p.id.startsWith(block.id + ":"))) continue;
    const { data, source } = lookup(project.circuits, block.circuit);
    if (data.version === "2") {
      // Retain catalog checks without passing logical-only sources to the compiler.
      const footprints = checkFootprints(data, source);
      if (!footprints.ok) throw new ProjectError([footprints.error], source);
      logicalOnly.push({ block: block.id, diagnostics: footprints.diagnostics });
      continue;
    }
    const { connections, ...circuit } = data;
    // The logical compiler has a single reference namespace. A partial
    // block can have several independent board namespaces, so compile the
    // original definition there. The view retains every occurrence's ref.
    const partial = logical.parts.some(p => p.board && p.id.startsWith(block.id + ":"));
    const components = partial ? circuit.components : circuit.components.map(c => ({
      ...c, ref: block.refs.find(r => r.id === c.id)?.value ?? c.ref,
    }));
    const result = await compileCircuit(local(data.project), encode({ ...circuit, components }));
    unassigned.push({ block: block.id, compilation: await at(source, () => accept(result, source).data),
      diagnostics: result.diagnostics });
  }
  const sheets = presentation(project.sheets, logical.parts);
  const geometry = boards.map(b => b.geometry);
  const inventory = boards.flatMap(b => b.inventory);
  const circuits = project.version === 2 ? project.circuits
    .filter(c => project.blocks.some(b => b.circuit === c.id))
    .map(({ id, data }) => ({
      id, version: data.version, unresolved: data.nets.filter(n => "status" in n).map(n => n.id),
    })) : undefined;
  const view = await at(assembly ? origins.at(-1)! : origins[0]!, () =>
    derive({ ...logical, sheets, inventory, boards: geometry, revision, links, assembly, notices: project.notices }, circuits));
  return { boards, unassigned, ...(circuits && { logicalOnly }), view: freeze(view) };
}

export type ProjectSnapshot = Snapshot<Awaited<ReturnType<typeof build>>>;

export async function compileProject(project: Project): Promise<ProjectSnapshot> {
  const data = await at(project.origins[0]!, () => build(project));
  return { contractVersion: 1, revision: project.revision, origins: project.origins, data };
}

export function toView(snapshot: ProjectSnapshot) {
  return snapshot.data.view;
}

export { inspectProject } from "./inspection.ts";
export { readPortable } from "./portable.ts";
export type { InspectionView, InspectionBoard } from "./inspection-types.ts";
