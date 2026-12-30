import type { CategoryNode } from '../types';
import { slugifyCategory } from './format';

/**
 * Pure 3-level Category Tree helpers mirroring Katalis's category module.
 * Level 1: Utama (parentId = null)
 * Level 2: Subkategori (parentId = level 1 id)
 * Level 3: Sub-subkategori / Tag Niche (parentId = level 2 id)
 */
export function buildCategoryNodesFromTree(
  tree: Record<string, Record<string, string[]>>,
  labelsId: Record<string, string> = {}
): CategoryNode[] {
  const nodes: CategoryNode[] = [];
  let sort = 1;

  for (const [lv1Name, lv2Map] of Object.entries(tree)) {
    const lv1Slug = slugifyCategory(lv1Name);
    const lv1Id = `cat_${lv1Slug}`;
    const labelId = labelsId[lv1Name];
    const lv1Aliases = [lv1Name.toLowerCase()];
    if (labelId) lv1Aliases.push(labelId.toLowerCase());
    nodes.push({
      id: lv1Id,
      parentId: null,
      name: lv1Name.trim(),
      labelId,
      slug: lv1Slug,
      level: 1,
      isActive: true,
      sortOrder: sort++,
      aliases: Array.from(new Set(lv1Aliases)),
    });

    if (!lv2Map || typeof lv2Map !== 'object') continue;
    let subSort = 1;
    for (const [lv2Name, lv3List] of Object.entries(lv2Map)) {
      const lv2Slug = slugifyCategory(lv2Name);
      const lv2Id = `cat_${lv1Slug}__${lv2Slug}`;
      nodes.push({
        id: lv2Id,
        parentId: lv1Id,
        name: lv2Name.trim(),
        slug: lv2Slug,
        level: 2,
        isActive: true,
        sortOrder: subSort++,
        aliases: [lv2Name.toLowerCase()],
      });

      if (!Array.isArray(lv3List)) continue;
      let leafSort = 1;
      for (const lv3Name of lv3List) {
        const clean = String(lv3Name).trim();
        if (!clean) continue;
        const lv3Slug = slugifyCategory(clean);
        nodes.push({
          id: `cat_${lv1Slug}__${lv2Slug}__${lv3Slug}`,
          parentId: lv2Id,
          name: clean,
          slug: lv3Slug,
          level: 3,
          isActive: true,
          sortOrder: leafSort++,
          aliases: [clean.toLowerCase()],
        });
      }
    }
  }
  return nodes;
}

export function getRootCategories(nodes: CategoryNode[], includeInactive = false): CategoryNode[] {
  return nodes
    .filter((n) => n.level === 1 && (includeInactive || n.isActive))
    .sort((a, b) => a.sortOrder - b.sortOrder || a.name.localeCompare(b.name, 'id'));
}

export function getChildCategories(
  nodes: CategoryNode[],
  parentId: string,
  includeInactive = false
): CategoryNode[] {
  return nodes
    .filter((n) => n.parentId === parentId && (includeInactive || n.isActive))
    .sort((a, b) => a.sortOrder - b.sortOrder || a.name.localeCompare(b.name, 'id'));
}

export function buildSubcategoriesMap(
  nodes: CategoryNode[],
  includeInactive = false
): Record<string, string[]> {
  const map: Record<string, string[]> = {};
  const roots = getRootCategories(nodes, includeInactive);
  for (const root of roots) {
    const children = getChildCategories(nodes, root.id, includeInactive);
    map[root.name] = children.map((c) => c.name);
  }
  return map;
}

export function buildNestedCategoryTree(
  nodes: CategoryNode[],
  includeInactive = true
): Record<string, Record<string, string[]>> {
  const tree: Record<string, Record<string, string[]>> = {};
  for (const lv1 of getRootCategories(nodes, includeInactive)) {
    tree[lv1.name] = {};
    for (const lv2 of getChildCategories(nodes, lv1.id, includeInactive)) {
      const lv3 = getChildCategories(nodes, lv2.id, includeInactive);
      tree[lv1.name][lv2.name] = lv3.map((n) => n.name);
    }
  }
  return tree;
}

export function collectDescendantIds(nodes: CategoryNode[], rootId: string): Set<string> {
  const result = new Set<string>([rootId]);
  let added = true;
  while (added) {
    added = false;
    for (const node of nodes) {
      if (node.parentId && result.has(node.parentId) && !result.has(node.id)) {
        result.add(node.id);
        added = true;
      }
    }
  }
  return result;
}

export function matchCategoryByNameOrAlias(
  nodes: CategoryNode[],
  query: string,
  level?: 1 | 2 | 3
): CategoryNode | null {
  const normalized = slugifyCategory(query);
  if (!normalized) return null;
  return (
    nodes.find((n) => {
      if (level && n.level !== level) return false;
      if (n.slug === normalized) return true;
      if (slugifyCategory(n.name) === normalized) return true;
      return n.aliases.some((a) => slugifyCategory(a) === normalized);
    }) ?? null
  );
}
