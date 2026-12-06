import * as THREE from 'three';

/* =====================================================================
 *  MATERIAIS
 *  O enunciado exige MeshLambertMaterial em todos os objetos (exceto as
 *  chaves, que usam Phong). Modelos importados (GLTF) vêm com
 *  MeshStandardMaterial, então convertemos aqui mantendo cor/texturas/emissivo.
 * ===================================================================== */

const cache = new WeakMap();

export function toLambert(material) {
    if (!material || material.isMeshLambertMaterial) return material;
    if (cache.has(material)) return cache.get(material);

    const m = new THREE.MeshLambertMaterial({
        name: material.name,
        color: material.color ? material.color.clone() : new THREE.Color(0xffffff),
        map: material.map ?? null,
        emissive: material.emissive ? material.emissive.clone() : new THREE.Color(0x000000),
        emissiveMap: material.emissiveMap ?? null,
        emissiveIntensity: material.emissiveIntensity ?? 1,
        alphaMap: material.alphaMap ?? null,
        aoMap: material.aoMap ?? null,
        transparent: material.transparent,
        opacity: material.opacity,
        alphaTest: material.alphaTest,
        side: material.side,
        vertexColors: material.vertexColors,
    });
    cache.set(material, m);
    return m;
}

/** Troca, em toda a hierarquia, os materiais por MeshLambertMaterial. */
export function convertToLambert(root) {
    root.traverse((o) => {
        if (!o.isMesh) return;
        o.material = Array.isArray(o.material) ? o.material.map(toLambert) : toLambert(o.material);
    });
    return root;
}
