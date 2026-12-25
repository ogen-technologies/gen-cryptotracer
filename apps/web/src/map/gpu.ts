import projectionSource from './projection.glsl?raw';
import nodeVertex from './node.vert?raw';
import nodeFragment from './node.frag?raw';
import edgeVertex from './edge.vert?raw';
import edgeFragment from './edge.frag?raw';
import { edgeStroke, flowArrow, linkDirections } from './arrows.ts';
import { strokeVisibility, type RenderView } from './visual-density.ts';
import { displayedRoute } from './visual-links.ts';
import { linkBorn, type FrameData, type Projection } from './geometry.ts';
import { contextColor, contextLinkOpacity, contextNodeOpacity, focusedNodeOpacity, linkColor, linkOpacity,
  mutedNode, onSelectedPath, orbitNodeOpacity, type MapNode } from './layout.ts';

function shaderProgram(gl: WebGL2RenderingContext, vertex: string, fragment: string) {
  const program = gl.createProgram()!;
  try {
    for (const [type, body] of [
      [gl.VERTEX_SHADER, projectionSource + vertex],
      [gl.FRAGMENT_SHADER, fragment],
    ] as const) {
      const shader = gl.createShader(type)!;
      try {
        gl.shaderSource(shader, '#version 300 es\nprecision highp float;\n' + body);
        gl.compileShader(shader);
        if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS))
          throw Error(gl.getShaderInfoLog(shader) || 'Shader WebGL invalide.');
        gl.attachShader(program, shader);
      } finally {
        gl.deleteShader(shader);
      }
    }
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS))
      throw Error(gl.getProgramInfoLog(program) || 'Programme WebGL invalide.');
    return program;
  } catch (e) {
    gl.deleteProgram(program);
    throw e;
  }
}
function batch(
  gl: WebGL2RenderingContext,
  vertex: string,
  fragment: string,
  sizes: number[],
  instanced: boolean,
) {
  const program = shaderProgram(gl, vertex, fragment),
    vao = gl.createVertexArray()!,
    buffer = gl.createBuffer()!;
  const stride = sizes.reduce((a, b) => a + b, 0);
  gl.bindVertexArray(vao);
  gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
  let offset = 0;
  sizes.forEach((size, i) => {
    gl.enableVertexAttribArray(i);
    gl.vertexAttribPointer(i, size, gl.FLOAT, false, stride * 4, offset * 4);
    gl.vertexAttribDivisor(i, Number(instanced));
    offset += size;
  });
  gl.bindVertexArray(null);
  const uniform = Object.fromEntries(
    [
      'viewport',
      'center',
      'rotation',
      'scale',
      'rowSpread',
      'horizontalSpacing',
      'inverseDistance',
      'clockTime',
      'selected',
      'pixelRatio',
      'markerScale',
      'arrow',
      'curveSegments',
      'backgroundLinkOpacity',
    ].map((name) => [name, gl.getUniformLocation(program, name)]),
  );
  let cpu = new Float32Array(0),
    offsetAt = 0;
  return {
    fill(count: number, write: (data: Float32Array) => void) {
      gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
      if (count * stride > cpu.length) {
        cpu = new Float32Array(Math.max(8, 2 ** Math.ceil(Math.log2(count))) * stride);
        gl.bufferData(gl.ARRAY_BUFFER, cpu.byteLength, gl.DYNAMIC_DRAW);
      }
      if (count) {
        write(cpu);
        gl.bufferSubData(gl.ARRAY_BUFFER, 0, cpu.subarray(0, count * stride));
      }
    },
    patch(row:number,field:number,values:Float32Array) {
      gl.bindBuffer(gl.ARRAY_BUFFER,buffer);
      gl.bufferSubData(gl.ARRAY_BUFFER,(row*stride+field)*4,values);
    },
    offset(first: number) {
      if (first === offsetAt) return;
      offsetAt = first;
      gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
      let offset = stride * first;
      sizes.forEach((size, i) => {
        gl.vertexAttribPointer(i, size, gl.FLOAT, false, stride * 4, offset * 4);
        offset += size;
      });
    },
    bind(v: Projection, t: number, s: number, dpr: number, density: number) {
      gl.useProgram(program);
      gl.bindVertexArray(vao);
      gl.uniform2f(uniform.viewport, v.width, v.height);
      gl.uniform2f(uniform.center, v.cx, v.cy);
      gl.uniform4f(uniform.rotation, v.cosY, v.sinY, v.cosP, v.sinP);
      gl.uniform1f(uniform.scale, v.scale);
      gl.uniform1f(uniform.rowSpread, v.spread);
      gl.uniform1f(uniform.horizontalSpacing, v.horizontal);
      gl.uniform1f(uniform.inverseDistance, v.inverseDistance);
      gl.uniform1f(uniform.clockTime, t);
      gl.uniform1f(uniform.selected, s);
      gl.uniform1f(uniform.pixelRatio, dpr);
      gl.uniform1f(uniform.markerScale, density);
    },
    uniform,
    dispose() {
      gl.deleteVertexArray(vao);
      gl.deleteBuffer(buffer);
      gl.deleteProgram(program);
    },
  };
}
const rgbCache = new Map<string, number[]>();
function rgb(value: string) {
  if (!rgbCache.has(value)) {
    const i = parseInt(value.slice(1), 16);
    rgbCache.set(
      value,
      [i >> 16, (i >> 8) & 255, i & 255].map((n) => n / 255),
    );
  }
  return rgbCache.get(value)!;
}
export function createGpu(canvas: HTMLCanvasElement) {
  const gl = canvas.getContext('webgl2', {
    alpha: true,
    antialias: true,
    depth: true,
    stencil: false,
    premultipliedAlpha: true,
  });
  if (!gl) return null;
  const nodes = batch(gl, nodeVertex, nodeFragment, [3, 3, 4, 4, 3], false);
  let lines: ReturnType<typeof batch>;
  try {
    const dimensions = Object.entries({ ...edgeStroke, ...flowArrow }).map(([name, value]) => `const float ${name} = ${value.toFixed(3)};\n`).join('');
    lines = batch(gl, dimensions + edgeVertex, dimensions + edgeFragment, [3, 3, 3, 3, 4, 4, 4, 4], true);
  } catch (e) {
    nodes.dispose();
    throw e;
  }
  gl.enable(gl.BLEND);
  gl.blendFuncSeparate(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA, gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
  let lastFrame: FrameData | undefined, lastView: RenderView | undefined;
  type Range = [start: number, count: number];
  let nodeRanges: Range[] = [],
    edgeRanges: Range[] = [];
  function ranges<T>(all: T[], shown: T[]): Range[] {
    if (all.length === shown.length) return [[0, all.length]];
    const selected = new Set(shown),
      result: Range[] = [];
    for (let i = 0; i < all.length; i++)
      if (selected.has(all[i])) {
        const prior = result.at(-1);
        if (prior && prior[0] + prior[1] === i) prior[1]++;
        else result.push([i, 1]);
      }
    return result;
  }
  let indexed = false, directions = 0;
  const glyphs = new Map<number, number>(), ends = new Map<number, number[]>();
  return {
    upload(shown: RenderView, m: FrameData, vertices: MapNode[], source: RenderView) {
      // The navigation sample already covers the viewport and a small margin.
      // Clip those strokes in hardware, keeping one instance buffer and one
      // draw call as the camera moves. Picking still uses the clipped list.
      const preview = source.ink?.preview;
      const resident = source.nodes.length < 160 && source.links.length < 450;
      const view = preview ? { ...shown, links: source.links } : resident ? source : shown;
      const nNodes = view.nodes.length,
        nEdges = view.links.length;
      nodeRanges = ranges(view.nodes, shown.nodes);
      edgeRanges = preview ? [[0, nEdges]] : ranges(view.links, shown.links);
      if (m === lastFrame && view === lastView) return false;
      if (indexed && (lastView?.nodes !== view.nodes || lastView?.links !== view.links || lastView?.ink !== view.ink)) {
        indexed = false;
        glyphs.clear();
        ends.clear();
      }
      const rewroteNodes =
        lastFrame !== m ||
        lastView?.nodes !== view.nodes ||
        lastView?.near !== view.near ||
        lastView?.spectrumNodes !== view.spectrumNodes ||
        lastView?.path !== view.path;
      if (rewroteNodes)
        nodes.fill(nNodes, (data) => {
          let i = 0;
          for (const n of view.nodes) {
            const v = m.nodes[n.index];
            const muted = mutedNode(n, view.spectrumNodes);
            data.set(
              [
                v.from.x,
                v.from.y,
                v.from.z,
                v.to.x,
                v.to.y,
                v.to.z,
                v.start,
                v.born,
                n.radius,
                n.glyph,
                ...rgb(muted ? contextColor : n.color),
                n.index,
                orbitNodeOpacity(n),
                focusedNodeOpacity(n, view),
                muted ? contextNodeOpacity : 1,
              ],
              i,
            );
            i += 17;
          }
        });
      // Camera clipping can change just the visible nodes. The instance buffer
      // already contains the correct endpoints, arrows and colors in that case.
      const reuseEdges = lastFrame === m && lastView?.links === view.links && lastView.ink === view.ink &&
        lastView.path === view.path && lastView.family === view.family;
      lastFrame = m;
      lastView = view;
      // Pending arrangement edits may still need to patch the line buffer.
      if (reuseEdges) return false;
      directions = 0;
      lines.fill(nEdges, (data) => {
        let i = 0;
        for (const l of view.links) {
          const path = displayedRoute(l, view.ink?.routes);
          const a = m.nodes[path.a],
            b = m.nodes[path.b],
            arrows = view.ink?.hidden.has(l) ? 0 : linkDirections(l);
          directions |= arrows;
          data.set(
            [
              a.from.x,
              a.from.y,
              a.from.z,
              a.to.x,
              a.to.y,
              a.to.z,
              b.from.x,
              b.from.y,
              b.from.z,
              b.to.x,
              b.to.y,
              b.to.z,
              a.start,
              b.start,
              linkBorn(m, l),
              path.lane,
              ...rgb(linkColor(l, view)),
              linkOpacity(l, vertices),
              l.a,
              l.b,
              !(l.flow?.pair.events ?? l.data.count) ? 1 : l.flow?.unmeasured ? 2 : 0,
              Number(l.tree && m.nodes[l.a].born > m.nodes[l.b].born),
              onSelectedPath(l, view.path) ? 1 : view.ink?.strong.has(l) ? -1 : 0,
              l.flow?.width ?? -1,
              arrows,
              strokeVisibility(view.ink, l) * (l.flow?.muted ? contextLinkOpacity : 1),
            ],
            i,
          );
          i += 28;
        }
      });
      return rewroteNodes;
    },
    move(ids:Set<number>, frames:FrameData) {
      if(!lastView || !ids.size) return;
      if (!indexed) {
        indexed = true;
        lastView.nodes.forEach((n,i)=>glyphs.set(n.index,i));
        const routes = lastView.ink?.routes;
        lastView.links.forEach((l, i) => {
          const path = displayedRoute(l, routes);
          [path.a, path.b].forEach((n, side) => {
            const list = ends.get(n), item = 2 * i + side;
            if (list) list.push(item); else ends.set(n, [item]);
          });
        });
      }
      const coordinates=new Float32Array(6);
      for(const id of ids) {
        const {from,to}=frames.nodes[id];
        coordinates.set([from.x,from.y,from.z,to.x,to.y,to.z]);
        const glyph=glyphs.get(id);if(glyph!==undefined)nodes.patch(glyph,0,coordinates);
        for(const end of ends.get(id)??[]) lines.patch(Math.floor(end/2),end%2*6,coordinates);
      }
    },
    draw(v: Projection, time: number, selected: number, dpr: number, density: number, backgroundLinkOpacity: number,
      segments: number, prefix?: { nodes: number; links: number }) {
      gl.viewport(0, 0, canvas.width, canvas.height);
      gl.clearColor(0, 0, 0, 0);
      gl.disable(gl.DEPTH_TEST);
      gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
      lines.bind(v, time, selected, dpr, density);
      gl.uniform1f(lines.uniform.backgroundLinkOpacity, backgroundLinkOpacity);
      gl.uniform1i(lines.uniform.arrow, 0);
      gl.uniform1f(lines.uniform.curveSegments, segments);
      for (const [first, count] of prefix ? [[0, prefix.links]] : edgeRanges) {
        lines.offset(first);
        gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, (segments+1)*2, count);
      }
      if (!prefix && directions && lastView?.family !== 'relations') {
        gl.uniform1i(lines.uniform.arrow, 1);
        // The first and second triangles are the forward and reverse heads.
        // A unidirectional batch needs only one of them.
        const firstVertex = directions === 2 ? 3 : 0;
        const vertices = directions === 3 ? 6 : 3;
        for (const [first, count] of edgeRanges) {
          lines.offset(first);
          gl.drawArraysInstanced(gl.TRIANGLES, firstVertex, vertices, count);
        }
      }
      if (v.inverseDistance > 0) gl.enable(gl.DEPTH_TEST);
      nodes.bind(v, time, selected, dpr, density);
      for (const [first, count] of prefix ? [[0,prefix.nodes]] : nodeRanges) gl.drawArrays(gl.POINTS, first, count);
      gl.bindVertexArray(null);
    },
    dispose() {
      lines.dispose();
      nodes.dispose();
    },
  };
}
