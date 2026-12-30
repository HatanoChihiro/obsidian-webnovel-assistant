import type { GraphNode, GraphEdge, GraphData } from '../../services/RelationGraphManager';
import { GraphRenderer, type EdgeRenderTask, type GraphRenderState } from './GraphRenderer';

export interface GraphInteractionCallbacks {
	requestRender: () => void;
	onNodeDoubleClick: (node: GraphNode) => void;
	onBackgroundDoubleClick: () => void;
	onNodeHover: (node: GraphNode | null, e: MouseEvent) => void;
	onNodeDragStart: (node: GraphNode) => void;
	onNodeDrag: (node: GraphNode, x: number, y: number) => void;
	onNodeDragEnd: (node: GraphNode) => void;
	onCanvasMouseLeave?: (e: MouseEvent) => void;
	onViewportInteraction?: () => void;
	onEdgeClick?: (edge: GraphEdge, screenX: number, screenY: number) => void;
	onBackgroundClick?: () => void;
}

export interface GraphInteractionOptions {
	zoomSensitivity?: number;
}

export class GraphInteractionController {
	private state: GraphRenderState;
	private layout: GraphData | null = null;
	private canvas: HTMLCanvasElement;
	private callbacks: GraphInteractionCallbacks;
	private options?: GraphInteractionOptions;
	private ownerWindow: Window;
	
	private isPanning: boolean = false;
	private panPending: boolean = false;
	private hasDragged: boolean = false;
	private pressedEdge: GraphEdge | null = null;
	private panStartX: number = 0;
	private panStartY: number = 0;
	private pointerDownClientX: number = 0;
	private pointerDownClientY: number = 0;
	private pointerDownButton: number = -1;
	private draggedNode: GraphNode | null = null;
	private lastCursorIsPointer: boolean | null = null;
	private lastCursorIsGrabbing: boolean | null = null;
	
	private lastClickTime: number = 0;
	private lastClickedNode: GraphNode | null = null;
	
	// Touch pinch-to-zoom
	private initialPinchDistance: number = 0;
	private initialPinchScale: number = 1;
	private initialPinchPanX: number = 0;
	private initialPinchPanY: number = 0;
	private initialPinchCenter: { x: number, y: number } | null = null;

	private boundHandleMouseDown = this.handleMouseDown.bind(this);
	private boundHandleMouseMove = this.handleMouseMove.bind(this);
	private boundHandleMouseUp = this.handleMouseUp.bind(this);
	private boundHandleMouseLeave = this.handleMouseLeave.bind(this);
	private boundHandleWheel = this.handleWheel.bind(this);
	private boundHandleContextMenu = (e: MouseEvent) => e.preventDefault();
	
	private boundHandleTouchStart = this.handleTouchStart.bind(this);
	private boundHandleTouchMove = this.handleTouchMove.bind(this);
	private boundHandleTouchEnd = this.handleTouchEnd.bind(this);

	constructor(
		canvas: HTMLCanvasElement,
		initialState: GraphRenderState,
		callbacks: GraphInteractionCallbacks,
		options?: GraphInteractionOptions
	) {
		this.canvas = canvas;
		this.state = initialState;
		this.callbacks = callbacks;
		this.options = options;
		this.ownerWindow = canvas.ownerDocument?.defaultView ?? window;
	}

	public bindEvents() {
		this.canvas.addEventListener('mousedown', this.boundHandleMouseDown);
		this.canvas.addEventListener('mousemove', this.boundHandleMouseMove);
		this.canvas.addEventListener('mouseleave', this.boundHandleMouseLeave);
		this.ownerWindow.addEventListener?.('mouseup', this.boundHandleMouseUp);
		this.canvas.addEventListener('wheel', this.boundHandleWheel, { passive: false });
		this.canvas.addEventListener('contextmenu', this.boundHandleContextMenu);
		
		this.canvas.addEventListener('touchstart', this.boundHandleTouchStart, { passive: false });
		this.canvas.addEventListener('touchmove', this.boundHandleTouchMove, { passive: false });
		this.canvas.addEventListener('touchend', this.boundHandleTouchEnd);
		this.canvas.addEventListener('touchcancel', this.boundHandleTouchEnd);
	}

	public unbindEvents() {
		this.canvas.removeEventListener('mousedown', this.boundHandleMouseDown);
		this.canvas.removeEventListener('mousemove', this.boundHandleMouseMove);
		this.canvas.removeEventListener('mouseleave', this.boundHandleMouseLeave);
		this.ownerWindow.removeEventListener?.('mouseup', this.boundHandleMouseUp);
		this.canvas.removeEventListener('wheel', this.boundHandleWheel);
		this.canvas.removeEventListener('contextmenu', this.boundHandleContextMenu);
		
		this.canvas.removeEventListener('touchstart', this.boundHandleTouchStart);
		this.canvas.removeEventListener('touchmove', this.boundHandleTouchMove);
		this.canvas.removeEventListener('touchend', this.boundHandleTouchEnd);
		this.canvas.removeEventListener('touchcancel', this.boundHandleTouchEnd);
		this.canvas.classList?.remove?.('is-pointer', 'is-grabbing');
		this.lastCursorIsPointer = null;
		this.lastCursorIsGrabbing = null;
	}

	public updateLayout(layout: GraphData) {
		this.layout = layout;
		if (this.draggedNode && !layout.nodes.includes(this.draggedNode)) {
			this.draggedNode = null;
		}
		if (this.lastClickedNode && !layout.nodes.includes(this.lastClickedNode)) {
			this.lastClickedNode = null;
		}
		if (this.pressedEdge && !layout.edges.includes(this.pressedEdge)) {
			this.pressedEdge = null;
		}
	}

	public getState(): GraphRenderState {
		return this.state;
	}

	public setState(newState: Partial<GraphRenderState>) {
		Object.assign(this.state, newState);
	}

	private screenToGraph(screenX: number, screenY: number): { x: number; y: number } {
		const rect = this.canvas.getBoundingClientRect();
		const mouseX = screenX - rect.left;
		const mouseY = screenY - rect.top;
		const width = rect.width;
		const height = rect.height;
		const x = (mouseX - width / 2 - this.state.panX) / this.state.scale + width / 2;
		const y = (mouseY - height / 2 - this.state.panY) / this.state.scale + height / 2;
		return { x, y };
	}

	private getActiveFocusNodeIds(): Set<string> | null {
		const selected = this.state.selectedNode;
		if (!selected || !this.layout) return null;
		const activeIds = new Set<string>([selected.id]);
		for (const edge of this.layout.edges) {
			if (edge.source === selected.id) {
				activeIds.add(edge.target);
			} else if (edge.target === selected.id) {
				activeIds.add(edge.source);
			}
		}
		return activeIds;
	}

	private isEdgeInteractiveInFocus(task: EdgeRenderTask): boolean {
		const selected = this.state.selectedNode;
		if (!selected) return true;
		const edgeKey = `${task.edge.source}→${task.edge.target}|${task.edge.label}`;
		if (this.state.selectedEdgeKey && this.state.selectedEdgeKey === edgeKey) {
			return true;
		}
		return Boolean(task.isHighlighted) || task.edge.source === selected.id || task.edge.target === selected.id;
	}

	private findNodeAt(gx: number, gy: number, activeNodeIds?: Set<string> | null): GraphNode | null {
		if (!this.layout) return null;
		
		const hitRadius = Math.max(6, GraphRenderer.NODE_HIGHLIGHT_RADIUS);
		const hitRadiusSq = hitRadius * hitRadius;
		for (let i = this.layout.nodes.length - 1; i >= 0; i--) {
			const n = this.layout.nodes[i];
			if (activeNodeIds && !activeNodeIds.has(n.id)) continue;
			const dx = n.x - gx;
			const dy = n.y - gy;
			if (dx * dx + dy * dy <= hitRadiusSq) {
				return n;
			}
		}
		return null;
	}

	private findEdgeLabelAt(gx: number, gy: number, highlightedOnly: boolean): GraphEdge | null {
		const tasks = this.state.lastEdgeTasks;
		if (!tasks || tasks.length === 0) return null;

		const matchesBox = (task: EdgeRenderTask): boolean => {
			if (task.edge.type !== 'explicit') return false;
			if (!task.showLabel || task.bgWidth <= 0 || task.bgHeight <= 0) return false;
			if (highlightedOnly && !this.isEdgeInteractiveInFocus(task)) return false;
			const halfW = task.bgWidth / 2 + 4;
			const halfH = task.bgHeight / 2 + 4;
			return Math.abs(gx - task.labelX) <= halfW && Math.abs(gy - task.labelY) <= halfH;
		};

		// First pass: non-overlapped labels (or the currently selected edge)
		for (const task of tasks) {
			const edgeKey = `${task.edge.source}→${task.edge.target}|${task.edge.label}`;
			const isSelectedEdge = Boolean(this.state.selectedEdgeKey && this.state.selectedEdgeKey === edgeKey);
			if (task.isOverlapped && !isSelectedEdge) continue;
			if (matchesBox(task)) return task.edge;
		}

		// In focus mode, allow clicking overlapped highlighted labels too so every relation stays accessible
		if (highlightedOnly) {
			for (const task of tasks) {
				if (matchesBox(task)) return task.edge;
			}
		}

		return null;
	}

	private findEdgeLineAt(gx: number, gy: number, highlightedOnly: boolean): GraphEdge | null {
		const tasks = this.state.lastEdgeTasks;
		if (!tasks || tasks.length === 0) return null;

		const maxDist = 8 / Math.max(0.4, this.state.scale);
		let bestEdge: GraphEdge | null = null;
		let bestDist = maxDist;

		for (const task of tasks) {
			if (task.edge.type !== 'explicit') continue;
			if (highlightedOnly && !this.isEdgeInteractiveInFocus(task)) continue;
			let dist: number;
			if (task.offset !== 0) {
				const dx = task.tgt.x - task.src.x;
				const dy = task.tgt.y - task.src.y;
				const len = Math.hypot(dx, dy) || 1;
				const nx = -dy / len;
				const ny = dx / len;
				const cpx = (task.src.x + task.tgt.x) / 2 + nx * task.offset;
				const cpy = (task.src.y + task.tgt.y) / 2 + ny * task.offset;
				let minSampleDist = Infinity;
				let prevX = task.src.x;
				let prevY = task.src.y;
				for (let step = 1; step <= 8; step++) {
					const t = step / 8;
					const inv = 1 - t;
					const qx = inv * inv * task.src.x + 2 * inv * t * cpx + t * t * task.tgt.x;
					const qy = inv * inv * task.src.y + 2 * inv * t * cpy + t * t * task.tgt.y;
					minSampleDist = Math.min(minSampleDist, GraphRenderer.distToSegment(gx, gy, prevX, prevY, qx, qy));
					prevX = qx;
					prevY = qy;
				}
				dist = minSampleDist;
			} else {
				dist = GraphRenderer.distToSegment(gx, gy, task.src.x, task.src.y, task.tgt.x, task.tgt.y);
			}

			if (dist < bestDist) {
				bestDist = dist;
				bestEdge = task.edge;
			}
		}

		return bestEdge;
	}

	private findEdgeAt(gx: number, gy: number, highlightedOnly: boolean = false): GraphEdge | null {
		return this.findEdgeLabelAt(gx, gy, highlightedOnly) ?? this.findEdgeLineAt(gx, gy, highlightedOnly);
	}

	private resolveHitTarget(gx: number, gy: number): { node: GraphNode | null; edge: GraphEdge | null } {
		if (this.state.selectedNode !== null) {
			// In focus mode: highlighted relation labels take top priority over nodes underneath
			const labelEdge = this.findEdgeLabelAt(gx, gy, true);
			if (labelEdge) {
				return { node: null, edge: labelEdge };
			}
			const node = this.findNodeAt(gx, gy, this.getActiveFocusNodeIds());
			if (node) {
				return { node, edge: null };
			}
			const lineEdge = this.findEdgeLineAt(gx, gy, true);
			return { node: null, edge: lineEdge };
		}

		const node = this.findNodeAt(gx, gy, null);
		if (node) {
			return { node, edge: null };
		}
		return { node: null, edge: this.findEdgeAt(gx, gy, false) };
	}

	private updateCanvasCursor(isPointer: boolean): void {
		if (this.lastCursorIsPointer === isPointer) return;
		this.lastCursorIsPointer = isPointer;
		this.canvas.classList?.toggle?.('is-pointer', isPointer);
	}

	private updateCanvasGrabbing(isGrabbing: boolean): void {
		if (this.lastCursorIsGrabbing === isGrabbing) return;
		this.lastCursorIsGrabbing = isGrabbing;
		this.canvas.classList?.toggle?.('is-grabbing', isGrabbing);
	}

	private cancelHoverOnInteraction(): void {
		if (this.state.hoveredNode !== null) {
			this.state.hoveredNode = null;
			this.callbacks.requestRender();
		}
		this.callbacks.onViewportInteraction?.();
	}

	private handleMouseLeave(e: MouseEvent): void {
		this.updateCanvasCursor(false);
		const hadHoveredNode = this.state.hoveredNode !== null;
		if (hadHoveredNode) {
			this.state.hoveredNode = null;
			this.callbacks.requestRender();
		}
		if (this.callbacks.onCanvasMouseLeave) {
			this.callbacks.onCanvasMouseLeave(e);
		} else if (hadHoveredNode) {
			this.callbacks.onNodeHover(null, e);
		}
	}

	private handleMouseDown(e: MouseEvent): void {
		this.pointerDownClientX = e.clientX;
		this.pointerDownClientY = e.clientY;
		this.pointerDownButton = e.button;

		if (e.button === 0) {
			this.hasDragged = false;
			this.panPending = false;
			this.pressedEdge = null;
			this.cancelHoverOnInteraction();
			const pos = this.screenToGraph(e.clientX, e.clientY);
			const { node, edge: hitEdge } = this.resolveHitTarget(pos.x, pos.y);
			
			const now = Date.now();
			if (node) {
				const isDoubleClick = (now - this.lastClickTime < 300) && (this.lastClickedNode === node);
				this.lastClickTime = now;
				this.lastClickedNode = node;

				if (isDoubleClick) {
					this.state.selectedNode = node;
					this.callbacks.onNodeDoubleClick(node);
					this.lastClickTime = 0;
					this.lastClickedNode = null;
					return;
				}

				this.draggedNode = node;
				this.state.selectedNode = node;
				this.updateCanvasGrabbing(true);
				this.callbacks.onNodeDragStart(node);
			} else if (hitEdge) {
				this.lastClickTime = 0;
				this.lastClickedNode = null;
				this.pressedEdge = hitEdge;
				this.panPending = true;
				this.panStartX = e.clientX - this.state.panX;
				this.panStartY = e.clientY - this.state.panY;
			} else {
				const isDoubleClick = (now - this.lastClickTime < 300) && (this.lastClickedNode === null);
				this.lastClickTime = now;
				this.lastClickedNode = null;

				if (isDoubleClick) {
					this.callbacks.onBackgroundDoubleClick();
					this.lastClickTime = 0;
					this.lastClickedNode = null;
					return;
				}

				this.isPanning = true;
				this.updateCanvasGrabbing(true);
				this.panStartX = e.clientX - this.state.panX;
				this.panStartY = e.clientY - this.state.panY;
			}
			this.callbacks.requestRender();
		} else if (e.button === 1 || e.button === 2) {
			this.cancelHoverOnInteraction();
			this.isPanning = true;
			this.updateCanvasGrabbing(true);
			this.panStartX = e.clientX - this.state.panX;
			this.panStartY = e.clientY - this.state.panY;
			e.preventDefault();
		}
	}

	private handleMouseMove(e: MouseEvent): void {
		if (this.panPending) {
			const moveDist = Math.hypot(e.clientX - this.pointerDownClientX, e.clientY - this.pointerDownClientY);
			if (moveDist >= 5) {
				this.panPending = false;
				this.isPanning = true;
				this.updateCanvasGrabbing(true);
				this.pressedEdge = null;
				this.hasDragged = true;
				this.lastClickTime = 0;
				this.lastClickedNode = null;
				this.state.panX = e.clientX - this.panStartX;
				this.state.panY = e.clientY - this.panStartY;
				this.callbacks.requestRender();
			}
		} else if (this.isPanning) {
			const moveDist = Math.hypot(e.clientX - this.pointerDownClientX, e.clientY - this.pointerDownClientY);
			if (moveDist >= 5) {
				this.hasDragged = true;
				this.lastClickTime = 0;
				this.lastClickedNode = null;
			}
			this.state.panX = e.clientX - this.panStartX;
			this.state.panY = e.clientY - this.panStartY;
			this.callbacks.requestRender();
		} else if (this.draggedNode) {
			const pos = this.screenToGraph(e.clientX, e.clientY);
			this.callbacks.onNodeDrag(this.draggedNode, pos.x, pos.y);
		} else {
			const pos = this.screenToGraph(e.clientX, e.clientY);
			const { node, edge: hoveredEdge } = this.resolveHitTarget(pos.x, pos.y);
			this.updateCanvasCursor(Boolean(node || hoveredEdge));
			if (node !== this.state.hoveredNode) {
				this.state.hoveredNode = node;
				this.callbacks.onNodeHover(node, e);
				this.callbacks.requestRender();
			} else if (node) {
				// Continue hovering to update tooltip position if needed
				this.callbacks.onNodeHover(node, e);
			}
		}
	}

	private handleMouseUp(e: MouseEvent): void {
		const wasPanning = this.isPanning;
		const wasPanPending = this.panPending;
		const wasDraggingNode = Boolean(this.draggedNode);
		const downButton = this.pointerDownButton;
		const pressedEdge = this.pressedEdge;
		const hasDragged = this.hasDragged;
		const moveDist = Math.hypot(e.clientX - this.pointerDownClientX, e.clientY - this.pointerDownClientY);
		this.isPanning = false;
		this.panPending = false;
		this.pressedEdge = null;
		this.hasDragged = false;
		this.pointerDownButton = -1;
		this.updateCanvasGrabbing(false);

		if (this.draggedNode) {
			this.callbacks.onNodeDragEnd(this.draggedNode);
			this.draggedNode = null;
		} else if ((wasPanning || wasPanPending) && !wasDraggingNode && downButton === 0) {
			const isClick = !hasDragged && Number.isFinite(moveDist) && moveDist < 5;
			if (!isClick) return;
			const pos = this.screenToGraph(e.clientX, e.clientY);
			const edge = pressedEdge ?? this.findEdgeAt(pos.x, pos.y, this.state.selectedNode !== null);
			if (edge) {
				this.callbacks.onEdgeClick?.(edge, e.clientX, e.clientY);
			} else {
				if (this.state.selectedNode !== null) {
					this.state.selectedNode = null;
					this.callbacks.requestRender();
				}
				this.callbacks.onBackgroundClick?.();
			}
		}
	}

	private handleWheel(e: WheelEvent): void {
		e.preventDefault();
		this.cancelHoverOnInteraction();
		const minScale = 0.2;
		const maxScale = 5.0;

		const oldScale = this.state.scale;
		let newScale: number;

		if (this.options?.zoomSensitivity !== undefined) {
			const delta = -e.deltaY * this.options.zoomSensitivity;
			newScale = Math.max(minScale, Math.min(maxScale, oldScale + delta * oldScale));
		} else {
			const zoomDelta = e.deltaY > 0 ? -1 : 1;
			const zoomFactor = 1 + zoomDelta * 0.1;
			newScale = Math.max(minScale, Math.min(maxScale, oldScale * zoomFactor));
		}

		const rect = this.canvas.getBoundingClientRect();
		const mouseX = e.clientX - rect.left;
		const mouseY = e.clientY - rect.top;
		const width = rect.width;
		const height = rect.height;

		const dx = mouseX - width / 2;
		const dy = mouseY - height / 2;

		this.state.panX = dx - (dx - this.state.panX) * (newScale / oldScale);
		this.state.panY = dy - (dy - this.state.panY) * (newScale / oldScale);
		this.state.scale = newScale;

		this.callbacks.requestRender();
	}

	private beginPinch(t1: Touch, t2: Touch): void {
		const dx = t1.clientX - t2.clientX;
		const dy = t1.clientY - t2.clientY;
		this.initialPinchDistance = Math.hypot(dx, dy);
		this.initialPinchScale = this.state.scale;
		this.initialPinchPanX = this.state.panX;
		this.initialPinchPanY = this.state.panY;

		const rect = this.canvas.getBoundingClientRect();
		this.initialPinchCenter = {
			x: (t1.clientX + t2.clientX) / 2 - rect.left - rect.width / 2,
			y: (t1.clientY + t2.clientY) / 2 - rect.top - rect.height / 2
		};
	}

	private handleTouchStart(e: TouchEvent): void {
		this.cancelHoverOnInteraction();
		if (e.touches.length === 1) {
			const touch = e.touches[0];
			this.pointerDownClientX = touch.clientX;
			this.pointerDownClientY = touch.clientY;
			this.hasDragged = false;
			this.panPending = false;
			this.pressedEdge = null;
			const pos = this.screenToGraph(touch.clientX, touch.clientY);
			const { node, edge: hitEdge } = this.resolveHitTarget(pos.x, pos.y);
			
			const now = Date.now();
			if (node) {
				const isDoubleClick = (now - this.lastClickTime < 300) && (this.lastClickedNode === node);
				this.lastClickTime = now;
				this.lastClickedNode = node;

				if (isDoubleClick) {
					e.preventDefault();
					this.state.selectedNode = node;
					this.callbacks.onNodeDoubleClick(node);
					this.lastClickTime = 0;
					this.lastClickedNode = null;
					return;
				}

				e.preventDefault();
				this.draggedNode = node;
				this.state.selectedNode = node;
				this.updateCanvasGrabbing(true);
				this.callbacks.onNodeDragStart(node);
				this.callbacks.requestRender();
			} else if (hitEdge) {
				this.lastClickTime = 0;
				this.lastClickedNode = null;
				this.pressedEdge = hitEdge;
				this.panPending = true;
				this.panStartX = touch.clientX - this.state.panX;
				this.panStartY = touch.clientY - this.state.panY;
			} else {
				const isDoubleClick = (now - this.lastClickTime < 300) && (this.lastClickedNode === null);
				this.lastClickTime = now;
				this.lastClickedNode = null;

				if (isDoubleClick) {
					e.preventDefault();
					this.callbacks.onBackgroundDoubleClick();
					this.lastClickTime = 0;
					this.lastClickedNode = null;
					return;
				}

				this.isPanning = true;
				this.panStartX = touch.clientX - this.state.panX;
				this.panStartY = touch.clientY - this.state.panY;
				this.callbacks.requestRender();
			}
		} else if (e.touches.length === 2) {
			e.preventDefault();
			this.isPanning = false;
			this.panPending = false;
			this.pressedEdge = null;
			this.hasDragged = false;
			if (this.draggedNode) {
				this.callbacks.onNodeDragEnd(this.draggedNode);
				this.draggedNode = null;
			}
			
			this.beginPinch(e.touches[0], e.touches[1]);
		} else if (e.touches.length > 2) {
			e.preventDefault();
			this.initialPinchCenter = null;
		}
	}

	private handleTouchMove(e: TouchEvent): void {
		if (e.touches.length === 1) {
			const touch = e.touches[0];
			if (this.panPending) {
				const moveDist = Math.hypot(touch.clientX - this.pointerDownClientX, touch.clientY - this.pointerDownClientY);
				if (moveDist >= 8) {
					this.panPending = false;
					this.isPanning = true;
					this.pressedEdge = null;
					this.hasDragged = true;
					e.preventDefault();
					this.state.panX = touch.clientX - this.panStartX;
					this.state.panY = touch.clientY - this.panStartY;
					this.callbacks.requestRender();
				}
			} else if (this.isPanning) {
				const moveDist = Math.hypot(touch.clientX - this.pointerDownClientX, touch.clientY - this.pointerDownClientY);
				if (moveDist >= 8) {
					this.hasDragged = true;
				}
				e.preventDefault();
				this.state.panX = touch.clientX - this.panStartX;
				this.state.panY = touch.clientY - this.panStartY;
				this.callbacks.requestRender();
			} else if (this.draggedNode) {
				e.preventDefault();
				const pos = this.screenToGraph(touch.clientX, touch.clientY);
				this.callbacks.onNodeDrag(this.draggedNode, pos.x, pos.y);
			}
		} else if (e.touches.length === 2 && this.initialPinchCenter) {
			e.preventDefault();
			if (this.initialPinchDistance <= 0 || this.initialPinchScale <= 0) return;
			const minScale = 0.2;
			const maxScale = 5.0;
			const t1 = e.touches[0];
			const t2 = e.touches[1];
			const currentDist = Math.hypot(t1.clientX - t2.clientX, t1.clientY - t2.clientY);
			
			const scaleRatioToInit = currentDist / this.initialPinchDistance;
			let newScale = this.initialPinchScale * scaleRatioToInit;
			newScale = Math.max(minScale, Math.min(newScale, maxScale));
			const scaleRatio = newScale / this.initialPinchScale;

			const rect = this.canvas.getBoundingClientRect();
			const currCenterX = (t1.clientX + t2.clientX) / 2 - rect.left - rect.width / 2;
			const currCenterY = (t1.clientY + t2.clientY) / 2 - rect.top - rect.height / 2;

			this.state.panX = currCenterX - (this.initialPinchCenter.x - this.initialPinchPanX) * scaleRatio;
			this.state.panY = currCenterY - (this.initialPinchCenter.y - this.initialPinchPanY) * scaleRatio;
			this.state.scale = newScale;
			
			this.callbacks.requestRender();
		}
	}

	private handleTouchEnd(e: TouchEvent): void {
		if (e.touches.length === 0) {
			const wasPanning = this.isPanning;
			const wasPanPending = this.panPending;
			const wasDraggingNode = Boolean(this.draggedNode);
			const pressedEdge = this.pressedEdge;
			const hasDragged = this.hasDragged;
			this.isPanning = false;
			this.panPending = false;
			this.pressedEdge = null;
			this.hasDragged = false;
			if (this.draggedNode) {
				this.callbacks.onNodeDragEnd(this.draggedNode);
				this.draggedNode = null;
			} else if ((wasPanning || wasPanPending) && !wasDraggingNode && !hasDragged) {
				const changed = e.changedTouches?.[0];
				const clientX = changed?.clientX ?? this.pointerDownClientX;
				const clientY = changed?.clientY ?? this.pointerDownClientY;
				const moveDist = Math.hypot(clientX - this.pointerDownClientX, clientY - this.pointerDownClientY);
				if (Number.isFinite(moveDist) && moveDist < 8) {
					const pos = this.screenToGraph(clientX, clientY);
					const edge = pressedEdge ?? this.findEdgeAt(pos.x, pos.y, this.state.selectedNode !== null);
					if (edge) {
						this.callbacks.onEdgeClick?.(edge, clientX, clientY);
					} else {
						if (this.state.selectedNode !== null) {
							this.state.selectedNode = null;
							this.callbacks.requestRender();
						}
						this.callbacks.onBackgroundClick?.();
					}
				}
			}
			this.initialPinchCenter = null;
		} else if (e.touches.length === 2) {
			this.beginPinch(e.touches[0], e.touches[1]);
		} else if (e.touches.length === 1) {
			const wasPinching = this.initialPinchCenter !== null;
			this.initialPinchCenter = null;
			this.panPending = false;
			this.pressedEdge = null;
			this.hasDragged = wasPinching;
			const touch = e.touches[0];
			this.isPanning = true;
			this.pointerDownClientX = touch.clientX;
			this.pointerDownClientY = touch.clientY;
			this.panStartX = touch.clientX - this.state.panX;
			this.panStartY = touch.clientY - this.state.panY;
		}
	}
}

