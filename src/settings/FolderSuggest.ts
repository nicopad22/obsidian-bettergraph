import { AbstractInputSuggest, App, TFolder } from "obsidian";

export class FolderSuggest extends AbstractInputSuggest<TFolder> {
	constructor(
		app: App,
		private readonly inputEl: HTMLInputElement,
		private readonly onPick?: (folderPath: string) => void,
	) {
		super(app, inputEl);
	}

	protected getSuggestions(query: string): TFolder[] {
		const lower = query.trim().toLowerCase();
		const folders: TFolder[] = [];

		for (const abstract of this.app.vault.getAllLoadedFiles()) {
			if (!(abstract instanceof TFolder)) {
				continue;
			}
			// Skip root "/" folder since excluding "/" would match nothing or everything
			if (!abstract.path || abstract.path === "/") {
				continue;
			}
			if (!lower || abstract.path.toLowerCase().includes(lower)) {
				folders.push(abstract);
			}
		}

		folders.sort((a, b) => a.path.localeCompare(b.path));
		return folders.slice(0, 50);
	}

	renderSuggestion(folder: TFolder, el: HTMLElement): void {
		el.setText(folder.path);
	}

	selectSuggestion(folder: TFolder): void {
		this.inputEl.value = folder.path;
		this.inputEl.trigger("input");
		this.onPick?.(folder.path);
		this.close();
	}
}
