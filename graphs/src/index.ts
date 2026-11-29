import {
  LANGGRAPH_CATALOG as LOCAL_CATALOG,
  LANGGRAPH_GRAPH_IDS as LOCAL_IDS,
} from "@cogni/langgraph-graphs";
import { LANGGRAPH_CATALOG as SHARED_CATALOG } from "@cogni/shared-langgraph-graphs";
import { createNodeCatalog } from "@cogni/shared-langgraph-graphs/inproc";

export * from "@cogni/langgraph-graphs/graphs";
export { createCogniGraph, createCogniProgram } from "@cogni/shared-langgraph-graphs/graphs";

type NodeCatalogEntry = (typeof LOCAL_CATALOG)[string] & {
  readonly principal?: string;
};
function actsAsNodeAi(name: string): NodeCatalogEntry {
  const entry = LOCAL_CATALOG[name];
  if (!entry) throw new Error(`Missing Beacon graph: ${name}`);
  return { ...entry, principal: "node-ai" };
}
const productCatalog = {
  ...LOCAL_CATALOG,
  brain: actsAsNodeAi("brain"),
  content: actsAsNodeAi("content"),
  "autoresearch-single-lane": actsAsNodeAi("autoresearch-single-lane"),
  "autoresearch-syntropy-loop": actsAsNodeAi("autoresearch-syntropy-loop"),
  "autoresearch-registry-swarm": actsAsNodeAi("autoresearch-registry-swarm"),
  "operating-review": actsAsNodeAi("operating-review"),
};
export const LANGGRAPH_CATALOG = createNodeCatalog(SHARED_CATALOG, {
  omit: Object.keys(SHARED_CATALOG).filter(
    (name) => name !== "cogni" && name !== "work-prioritizer",
  ),
  add: productCatalog,
});
export const LANGGRAPH_GRAPH_IDS = {
  ...LOCAL_IDS,
  cogni: "langgraph:cogni" as const,
  "work-prioritizer": "langgraph:work-prioritizer" as const,
};
