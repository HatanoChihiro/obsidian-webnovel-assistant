export interface DraggableListOptions {
    container: HTMLElement;
    itemSelector: string;
    dragDataMimeType: string;
    getDragData: (el: HTMLElement) => string;
    onDrop: (fromData: string, toData: string, insertAfter: boolean) => void;
    canDrag?: () => boolean;
}

export class DraggableListHelper {
    static init(options: DraggableListOptions) {
        const { container, itemSelector, dragDataMimeType, getDragData, onDrop } = options;

		const onDragEnter = (e: DragEvent) => {
			if (options.canDrag && !options.canDrag()) return;
			if (!e.dataTransfer?.types.includes(dragDataMimeType)) return;
			e.preventDefault();
			const target = (e.target as HTMLElement).closest(itemSelector);
			if (!target) return;
		};

        const findClosestItem = (clientX: number, clientY: number): HTMLElement | null => {
            const items = Array.from(container.querySelectorAll<HTMLElement>(itemSelector));
            if (items.length === 0) return null;
            let closest: HTMLElement | null = null;
            let minDist = Infinity;
            for (const item of items) {
                const rect = item.getBoundingClientRect();
                const dx = Math.max(rect.left - clientX, 0, clientX - rect.right);
                const dy = Math.max(rect.top - clientY, 0, clientY - rect.bottom);
                const dist = dx * dx + dy * dy;
                if (dist < minDist) {
                    minDist = dist;
                    closest = item;
                }
            }
            return closest;
        };

		const onDragOver = (e: DragEvent) => {
			if (options.canDrag && !options.canDrag()) return;
			if (!e.dataTransfer?.types.includes(dragDataMimeType)) return;
			e.preventDefault();
			const directTarget = (e.target as HTMLElement).closest<HTMLElement>(itemSelector);
			const targetItem = directTarget ?? findClosestItem(e.clientX, e.clientY);
			
			container.querySelectorAll('.wn-drag-over-left, .wn-drag-over-right').forEach(el => {
				if (el !== targetItem) {
					el.removeClass('wn-drag-over-left');
					el.removeClass('wn-drag-over-right');
				}
			});

			if (!targetItem) return;

			const rect = targetItem.getBoundingClientRect();
			const midX = rect.left + rect.width / 2;
			if (e.clientX < midX) {
				targetItem.removeClass('wn-drag-over-right');
				targetItem.addClass('wn-drag-over-left');
			} else {
				targetItem.removeClass('wn-drag-over-left');
				targetItem.addClass('wn-drag-over-right');
			}
		};

		const onDragLeave = (_e: DragEvent) => {};

		const onDropEvent = (e: DragEvent) => {
			if (options.canDrag && !options.canDrag()) return;
			if (!e.dataTransfer?.types.includes(dragDataMimeType)) return;
			e.preventDefault();
			const directTarget = (e.target as HTMLElement).closest<HTMLElement>(itemSelector);
			const targetItem = directTarget ?? findClosestItem(e.clientX, e.clientY);
			
			container.querySelectorAll('.wn-drag-over-left, .wn-drag-over-right').forEach(el => {
				el.removeClass('wn-drag-over-left');
				el.removeClass('wn-drag-over-right');
			});

			if (!targetItem) return;

			const fromData = e.dataTransfer?.getData(dragDataMimeType);
			if (!fromData) return;

			const toData = getDragData(targetItem);
			if (!toData || fromData === toData) return;

			const rect = targetItem.getBoundingClientRect();
			const midX = rect.left + rect.width / 2;
			const insertAfter = e.clientX >= midX;

			onDrop(fromData, toData, insertAfter);
		};

		container.addEventListener('dragenter', onDragEnter);
		container.addEventListener('dragover', onDragOver);
		container.addEventListener('dragleave', onDragLeave);
		container.addEventListener('drop', onDropEvent);

		return () => {
			container.removeEventListener('dragenter', onDragEnter);
			container.removeEventListener('dragover', onDragOver);
			container.removeEventListener('dragleave', onDragLeave);
			container.removeEventListener('drop', onDropEvent);
		};
	}
}
