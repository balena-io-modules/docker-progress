/**
 * @license
 * Copyright 2016-2021 Balena Ltd.
 *
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 *    http://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */

import type * as Stream from 'stream';
import { finished } from 'node:stream';

import type {
	DockerVersion,
	ImagePushOptions,
	ImageBuildOptions,
	ImageBuildContext,
	AuthConfig,
	RegistryConfig,
} from 'dockerode';

export interface EngineVersion extends DockerVersion {
	Engine?: string;
}

export interface PullPushOptions {
	ignoreProgressErrorEvents?: boolean;
	authconfig?: Partial<AuthConfig> & {
		auth?: string;
		registrytoken?: string;
	};
	abortSignal?: AbortSignal;
}

export interface PullOptions extends PullPushOptions {
	/** The platform to pull, in the `os[/arch[/variant]]` format */
	platform?: string;
}

export interface PushOptions extends PullPushOptions {
	/** The tag to push, when it is not part of the image name */
	tag?: string;
}

export interface BuildOptions extends ImageBuildOptions {
	ignoreProgressErrorEvents?: boolean;
	authconfig?: AuthConfig & {
		auth?: string;
		registrytoken?: string;
	};
	registryconfig?: RegistryConfig & {
		[registryAddress: string]: {
			username?: string;
			password?: string;
			auth?: string;
			registrytoken?: string;
		};
	};
}

/** An engine event with the progress info added by docker-progress */
export interface ProgressEvent extends JSONMessage {
	percentage: number;
	/** A rendered progress bar, eg. `[=====>      ] 50%` */
	totalProgress: string;
}

export interface PullProgressEvent extends ProgressEvent {
	downloadedPercentage: number;
	extractedPercentage: number;
}

// The default event type of ProgressCallback
export type PushProgressEvent = ProgressEvent;

export type BuildProgressEvent = ProgressEvent &
	// Only while pulling the image of a FROM instruction
	Partial<
		Pick<PullProgressEvent, 'downloadedPercentage' | 'extractedPercentage'>
	>;

export type DeltaProgressEvent = Pick<
	ProgressEvent,
	'percentage' | 'totalProgress'
>;

export interface AggregatedProgressEvent extends ProgressEvent {
	/** The index of the aggregated progress callback that received the event */
	progressIndex: number;
}

export type ProgressCallback<T = ProgressEvent> = (eventObj: T) => void;

const DEFAULT_PROGRESS_BAR_STEP_COUNT = 50;

// https://github.com/moby/moby/blob/v26.1.5/api/types/types.go#L597
// https://github.com/moby/moby/blob/v26.1.5/distribution/push_v2.go#L256
// https://github.com/moby/moby/blob/v26.1.5/plugin/backend_linux.go#L462
interface ApiTypes_PushResult {
	Tag: string;
	Digest: string;
	Size: number;
}

// https://github.com/moby/moby/blob/v27.0.1/api/types/types.go#L462
// https://github.com/moby/moby/blob/v27.0.1/builder/dockerfile/builder.go#L226
// https://github.com/moby/moby/blob/v27.0.1/api/server/backend/build/backend.go#L85
interface ApiTypes_BuildResult {
	ID: string;
}

// https://github.com/opencontainers/image-spec/blob/v1.1.1/specs-go/v1/descriptor.go#L22
interface ImageSpecV1_Descriptor {
	/* MediaType is the media type of the object this schema refers to. */
	mediaType: string;
	/* Digest is the digest of the targeted content (typically a SHA256 string). */
	digest: string;
	/* Size specifies the size in bytes of the blob. Go's int64 is a standard 'number' in TS. */
	size: number;
	/* URLs specifies a list of URLs from which this object MAY be downloaded. */
	urls?: string[];
	/* Annotations contains arbitrary metadata relating to the targeted content. */
	annotations?: { [key: string]: string };
	/* Data is an embedding of the targeted content. This is encoded as a base64 string when marshalled to JSON. Go's []byte maps to 'string' (base64) in JSON. */
	data?: string;
	/* Platform describes the platform which the image in the manifest runs on. This should only be used when referring to a manifest. */
	platform?: {
		architecture: string;
		os: string;
	};
	/* ArtifactType is the IANA media type of this artifact. */
	artifactType?: string;
}
// https://github.com/moby/moby/blob/v27.0.1/api/types/auxprogress/push.go#L10
// https://github.com/moby/moby/blob/v27.0.1/daemon/containerd/image_push.go#L190
interface ApiTypesAuxProgress_ManifestPushedInsteadOfIndex {
	/** Always true */
	manifestPushedInsteadOfIndex: boolean;
	/** OriginalIndex is the descriptor of the original image index. */
	originalIndex: ImageSpecV1_Descriptor;
	/** SelectedManifest is the descriptor of the manifest that was pushed instead. */
	selectedManifest: ImageSpecV1_Descriptor;
}
// https://github.com/moby/moby/blob/v27.0.1/pkg/jsonmessage/jsonmessage.go#L31
export interface JSONProgress {
	current?: number;
	total?: number;
	start?: number;
	hidecounts?: boolean;
	units?: string;
}
// https://github.com/moby/moby/blob/v27.0.1/pkg/jsonmessage/jsonmessage.go#L21
export interface JSONError {
	code?: number;
	message?: string;
}
/** An event of the engine's JSON progress stream */
// https://github.com/moby/moby/blob/v27.0.1/pkg/jsonmessage/jsonmessage.go#L145
export interface JSONMessage {
	stream?: string;
	status?: string;
	progressDetail?: JSONProgress;
	/** @deprecated */
	progress?: string;
	id?: string;
	from?: string;
	time?: number;
	timeNano?: number;
	errorDetail?: JSONError;
	/** @deprecated in favour of `errorDetail` */
	error?: string;
	aux?:
		| ApiTypes_PushResult
		| ApiTypesAuxProgress_ManifestPushedInsteadOfIndex
		| ApiTypes_BuildResult
		// eg. the base64 encoded BuildKit trace of `moby.buildkit.trace` events
		// https://github.com/moby/moby/blob/v27.0.1/builder/builder-next/builder.go#L444
		| string; // | json.RawMessage
}

function tryExtractDigestHashFromAux(evt: JSONMessage): string | undefined {
	if (evt.aux == null || typeof evt.aux !== 'object') {
		return;
	}
	if ('Digest' in evt.aux && evt.aux.Digest) {
		return evt.aux.Digest;
	}
	if ('selectedManifest' in evt.aux && evt.aux.selectedManifest?.digest) {
		return evt.aux.selectedManifest.digest;
	}
}
function tryExtractImageIdFromAux(evt: JSONMessage): string | undefined {
	// The aux is not always an object, eg. BuildKit trace events have a string
	if (evt.aux != null && typeof evt.aux === 'object' && 'ID' in evt.aux) {
		return evt.aux.ID;
	}
}
function tryParseDigestHashFromStatus(evt: JSONMessage): string | undefined {
	if (typeof evt.status === 'string') {
		// https://github.com/moby/moby/blob/v27.0.1/daemon/containerd/image_push.go#L130
		// https://github.com/moby/moby/blob/v27.0.1/distribution/pull_v2.go#L457
		// https://github.com/moby/moby/blob/v27.0.1/daemon/containerd/image_pull.go#L118
		// The pull status is just `Digest: <digest>`, so the digest can be
		// followed by either whitespace or the end of the string
		const matchPull = evt.status.match(
			/[Dd]igest:\s([a-zA-Z0-9]+:[a-f0-9]+)(?:\s|$)/,
		);
		return matchPull?.[1];
	}
}

// The docker CLI fails on any `errorDetail`, see `JSONMessage.Display` in
// https://github.com/moby/moby/blob/v27.0.1/pkg/jsonmessage/jsonmessage.go
function getErrorEventMessage(evt: JSONMessage & { error?: unknown }): string {
	if (typeof evt.error === 'string' && evt.error !== '') {
		return evt.error;
	}
	if (typeof evt.errorDetail?.message === 'string' && evt.errorDetail.message) {
		return evt.errorDetail.message;
	}
	const code = evt.errorDetail?.code;
	return `Received an error event without a message${code != null ? ` (code ${code})` : ''}`;
}

async function awaitRegistryStream(
	stream: NodeJS.ReadableStream,
	onProgress: ProgressCallback<JSONMessage>,
	ignoreErrorEvents: boolean,
	// Pulls and pushes resolve with the digest of the image, builds with the ID
	// of the built image as they have no digest. Builds can stream the pull of
	// their base images, whose digest is not the result of the build
	operation: 'pull' | 'push' | 'build',
): Promise<string> {
	const JSONStream = await import('JSONStream');
	return await new Promise((resolve, reject) => {
		let contentHashFromAux: string | undefined;
		let contentHashFromStatus: string | undefined;
		let imageIdFromAux: string | undefined;
		let failed = false;
		const jsonStream: NodeJS.ReadWriteStream = JSONStream.parse(undefined);

		jsonStream.on('error', (error: Error) => {
			// `.pipe()` only unpipes the source on a parse error, which would leave
			// it, and the connection to the engine, open
			(stream as Partial<Stream.Readable>).destroy?.(error);
			reject(error);
		});
		jsonStream.on('close', () => {
			// eg. legacy streams' `.pipe()` destroys the JSON stream when the
			// source closes without ending (no-op once resolved)
			reject(
				Object.assign(new Error('Premature close'), {
					code: 'ERR_STREAM_PREMATURE_CLOSE',
				}),
			);
		});
		jsonStream.on('end', () => {
			if (operation === 'build') {
				resolve(imageIdFromAux ?? '');
			} else {
				// We prefer the digest found in the structured event object otherwise
				// we fallback to the one parsed from the logs.
				resolve(contentHashFromAux ?? contentHashFromStatus ?? '');
			}
		});
		jsonStream.on('data', (evt) => {
			// The rest of the current chunk, and any chunks already buffered on the
			// source, are still parsed after destroying it, so ignore them
			if (failed || typeof evt !== 'object') {
				return;
			}
			try {
				// `error` is deprecated in favour of `errorDetail`
				if ((evt.error || evt.errorDetail != null) && !ignoreErrorEvents) {
					throw new Error(getErrorEventMessage(evt));
				}
				// try to extract the result before forwarding the object
				if (operation === 'build') {
					const auxImageId = tryExtractImageIdFromAux(evt);
					if (auxImageId != null) {
						imageIdFromAux = auxImageId;
					}
				} else {
					const auxDigest = tryExtractDigestHashFromAux(evt);
					if (auxDigest != null) {
						contentHashFromAux = auxDigest;
					} else {
						const loggedDigest = tryParseDigestHashFromStatus(evt);
						if (loggedDigest != null) {
							contentHashFromStatus = loggedDigest;
						}
					}
				}
				onProgress(evt);
			} catch (error) {
				failed = true;
				try {
					(stream as NodeJS.ReadStream).destroy(error as Error);
					// eslint-disable-next-line @typescript-eslint/no-unnecessary-type-assertion
					reject(error as Error);
				} catch {
					stream.emit('error', error);
				}
			}
		});

		// Reject if the stream errors, and also if it closes without ending (eg.
		// destroyed without an error) as `.pipe()` would then never end the
		// JSON stream, leaving us waiting forever
		finished(stream, { writable: false }, (err) => {
			if (err) {
				reject(err);
			}
		});
		stream.pipe(jsonStream);
	});
}

/**
 * Build and return a Docker-like progress bar like this:
 * [==================================>               ] 64%
 */
function $renderProgress(percentage: number, stepCount: number): string {
	percentage = Math.min(Math.max(percentage, 0), 100);
	const barCount = Math.floor((stepCount * percentage) / 100);
	const spaceCount = stepCount - barCount;
	const bar = `[${'='.repeat(barCount)}>${' '.repeat(spaceCount)}]`;
	return `${bar} ${percentage}%`;
}

class ProgressTracker {
	protected layers: {
		[id: string]: { progress: number | null; coalesced: boolean };
	} = {};
	constructor(protected coalesceBelow = 0) {}

	addLayer(id: string) {
		this.layers[id] = { progress: null, coalesced: false };
	}

	linkLayer(id: string, tracker: ProgressTracker) {
		// Make sure there is a record to link, otherwise we would store undefined
		if (!tracker.layers[id]) {
			tracker.addLayer(id);
		}
		this.layers[id] = tracker.layers[id];
	}

	updateLayer(id: string, progress: { current: number; total: number }) {
		if (id == null) {
			return;
		}
		if (!this.layers[id]) {
			this.addLayer(id);
		}
		this.patchProgressEvent(progress);
		this.layers[id].coalesced =
			this.layers[id].progress == null && progress.total < this.coalesceBelow;
		this.layers[id].progress = progress.current / progress.total || 0; // prevent NaN when .total = 0
	}

	finishLayer(id: string) {
		this.updateLayer(id, { current: 1, total: 1 });
	}

	getProgress(): number {
		let sum = 0;
		let count = 0;
		for (const layer of Object.values(this.layers)) {
			if (layer.coalesced) {
				continue;
			}
			count++;
			sum += layer.progress ?? 0;
		}
		return count > 0 ? Math.round((100 * sum) / count) : 0;
	}

	patchProgressEvent(progress: { current: number; total: number }) {
		// some events arrive without .total
		progress.total ??= progress.current;
		// some events arrive with .current > .total
		progress.current = Math.min(progress.current, progress.total);
	}
}

class ProgressReporter {
	constructor(protected renderProgress: (percent: number) => string) {}

	protected checkProgressError(error: Error, extraInfo: string) {
		const prefix = `Progress error: [${extraInfo}]`;
		console.warn(prefix, error.message || error);
		error.message = `${prefix} ${error.message}`;
		throw error;
	}

	/**
	 * Return an image pull progress event handler that wraps another, transforming
	 * the image pull progress events to add some fields:
	 *   percentage, downloadedPercentage, extractedPercentage, totalProgress
	 *
	 * @param onProgress Image pull progress event handler to be wrapped
	 */
	pullProgress(
		onProgress: ProgressCallback<PullProgressEvent>,
	): ProgressCallback<JSONMessage> {
		const progressRenderer = this.renderProgress;
		const downloadProgressTracker = new ProgressTracker(100 * 1024); // 100 KB
		const extractionProgressTracker = new ProgressTracker(1024 * 1024); // 1 MB
		let lastPercentage = 0;
		return (evt: any) => {
			let id;
			let status;
			try {
				let downloadedPercentage;
				let extractedPercentage;
				({ id = '', status = '' } = evt);

				if (status === 'Pulling fs layer') {
					downloadProgressTracker.addLayer(id);
					extractionProgressTracker.addLayer(id);
				} else if (status === 'Ready to download') {
					// balena-os/balena-engine extracts layers as they're downloaded and omits
					// download stage events completely, only emitting extraction events.
					// We determine this is the case from the 'Ready to download' event
					// emitted once for each layer by balena-os/balena-engine at the start of
					// the pull. We then create a "link" of the progress record for the layer
					// between the download and extraction progress trackers by sharing
					// the record "pointer", so that later events affect progress in both
					// trackers. This simplifies handling this case a lot, because it
					// allows us to continue to assume there's always two stages in pull.
					downloadProgressTracker.linkLayer(id, extractionProgressTracker);
				} else if (status === 'Downloading') {
					downloadProgressTracker.updateLayer(id, evt.progressDetail);
				} else if (status === 'Extracting') {
					extractionProgressTracker.updateLayer(id, evt.progressDetail);
				} else if (status === 'Download complete') {
					downloadProgressTracker.finishLayer(id);
				} else if (status === 'Pull complete') {
					extractionProgressTracker.finishLayer(id);
				} else if (status === 'Already exists') {
					downloadProgressTracker.finishLayer(id);
					extractionProgressTracker.finishLayer(id);
				}

				if (
					status.startsWith('Status: Image is up to date for ') ||
					status.startsWith('Status: Downloaded newer image for ')
				) {
					downloadedPercentage = 100;
					extractedPercentage = 100;
				} else {
					downloadedPercentage = downloadProgressTracker.getProgress();
					extractedPercentage = extractionProgressTracker.getProgress();
				}

				let percentage = Math.floor(
					(downloadedPercentage + extractedPercentage) / 2,
				);
				percentage = lastPercentage = Math.max(percentage, lastPercentage);

				onProgress({
					...(evt as JSONMessage),
					percentage,
					downloadedPercentage,
					extractedPercentage,
					totalProgress: progressRenderer(percentage),
				});
			} catch (err) {
				this.checkProgressError(err as Error, `pull id=${id} status=${status}`);
			}
		};
	}

	buildProgress(
		onProgress: ProgressCallback<BuildProgressEvent>,
	): ProgressCallback<JSONMessage> {
		const progressRenderer = this.renderProgress;
		let lastStep = 1;
		let step = 0;
		let total = 1;
		let lastPercentage = 0;

		let progressCallback: ProgressCallback<JSONMessage> = () => void 0;

		return (evt: any) => {
			let stream;
			let id;
			let status;
			try {
				({ id, stream = '', status } = evt);

				// Check for a `Step n/total` message on the stream
				const streamComponents = stream.match(/^Step (\d+)\/(\d+)\s*:\s*(.+)/);
				if (streamComponents != null) {
					const [, stepStr, totalStr, instruction = ''] = streamComponents;
					// Parse as numbers, otherwise eg. `'10' >= '9'` is false
					step = parseInt(stepStr, 10) || 1;
					total = parseInt(totalStr, 10) || 1;

					// Normalize the lastPercentage by the number of steps
					lastPercentage = Math.floor((100 * (step - 1)) / total);

					// The `Step n/total` is only shown at the beginning
					// of the step. We re-create the pullProgress using the
					// new total step value
					if (step >= lastStep) {
						if (instruction.toLowerCase().startsWith('from')) {
							// If this is a FROM instruction, delegate progress to a new pullProgress
							// callback, scaled into this step's share of the build. Capture the
							// step, as it may change while this callback still gets events
							const fromStep = step;
							const fromTotal = total;
							progressCallback = this.pullProgress(({ percentage, ...e }) => {
								percentage = Math.floor(
									(100 * (fromStep - 1) + percentage) / fromTotal,
								);
								percentage = lastPercentage = Math.max(
									lastPercentage,
									percentage,
								);
								onProgress({
									...e,
									percentage,
									// Re-render the progress with the new value
									totalProgress: progressRenderer(percentage),
								});
							});
						} else {
							// Otherwise percentage will only increase with each step so we just
							// use that as percentage
							progressCallback = (e) => {
								onProgress({
									...e,
									percentage: lastPercentage,
									totalProgress: progressRenderer(lastPercentage),
								});
							};
						}
					}
					lastStep = step;
				}

				// Update the last percentage if the last step is finished
				if (stream.startsWith('Successfully built')) {
					lastPercentage = 100;
				}

				// Pass the event to the progress callback for rendering
				progressCallback(evt);
			} catch (err) {
				this.checkProgressError(
					err as Error,
					`build stream=${stream} id=${id} status=${status}`,
				);
			}
		};
	}

	deltaProgress(
		onProgress: ProgressCallback<DeltaProgressEvent>,
	): ProgressCallback<JSONMessage> {
		const progressRenderer = this.renderProgress;

		const state: {
			fingerprintingProgress: number;
			layerProgress: { [id: string]: number };
		} = {
			fingerprintingProgress: 0,
			layerProgress: {},
		};

		function calcProgress(
			current: number,
			p: { current: number; total: number },
		): number {
			if (p?.current == null || p.total == null || p.total <= 0) {
				return current;
			}
			return Math.max(current, Math.min(p.current / p.total, 1.0));
		}

		const layerEvents = [
			'Waiting',
			'Computing delta',
			'Delta complete',
			'Skipping common layer',
		];

		return (e: any) => {
			let id;
			let status;

			try {
				// Some basic sanity-check.
				// Errors are handled elsewhere for us.
				if (e?.status == null || e.error != null) {
					return;
				}

				({ id, status } = e);

				// Delta generation goes through the following stages:
				//
				// - Fingerprinting: the engine goes over the whole source image once and
				//   generates events with `status: "Fingerprinting"` and `id` equal to the full
				//   image name, exactly as given. Progress is reported in `progressDetail` which
				//   is an object of type `{ current: number, total: number }`. This stage ends
				//   with an event with `status: "Fingerprint complete"`.
				//
				// - Waiting: for each image layer, the engine emits a single event with
				//   `status: "Waiting"` and `id` the ID of the layer, and proceeds on to the
				//   next stage.
				//
				// - Generation: the engine goes over each layer, in the same order it emitted
				//   "Waiting" events for in the previous stage, and computes the diff with the
				//   corresponding layer on the destination image, emitting events with
				//   `status: "Computing delta"`, the layer ID contained in `id`, and progress
				//   contained in `progressDetail`. It is possible for `progressDetail.current`
				//   to *overshoot* `progressDetail.total`. When done, it emits an event with
				//   `status: "Delta complete"` and proceeds with the next layer. If the source
				//   and destination layers are identical, the engine emits a single event with
				//   `status: "Skipping common layer"` and moves on to the next layer. When all
				//   layers are complete (or skipped), the engine moves on to the next stage.
				//
				// - Complete: the engine emits an event with `status` containing the normal size
				//   of the image, the size of the delta and the improvement factor. It finally
				//   emits an event with `status` containing the generated delta image ID,
				//   `status: "Created delta: sha256:<64-byte content hash>"`.

				// Ensure we always emit a final 100%
				if (e.status.startsWith('Created delta: ')) {
					onProgress({ percentage: 100, totalProgress: progressRenderer(100) });
					return;
				}

				// Defensively check whether this is a layer-related event but `id` is
				// somehow not provided. This shouldn't happen in practice.
				if (e.id == null && layerEvents.includes(e.status)) {
					return;
				}

				switch (e.status) {
					case 'Fingerprinting':
						state.fingerprintingProgress = calcProgress(
							state.fingerprintingProgress,
							e.progressDetail,
						);
						break;
					case 'Fingerprint complete':
						state.fingerprintingProgress = 1.0;
						break;
					case 'Waiting':
						state.layerProgress[e.id] = 0.0;
						break;
					case 'Computing delta':
						state.layerProgress[e.id] = calcProgress(
							state.layerProgress[e.id] || 0.0,
							e.progressDetail,
						);
						break;
					case 'Skipping common layer':
					case 'Delta complete':
						state.layerProgress[e.id] = 1.0;
						break;
					default:
						// An expected but uninteresting event.
						// It could also be an unrecognized event but something must have
						// gone horribly wrong if that's the case and it's going to be quite
						// apparent because progress just won't update.
						return;
				}

				// Calculate the overall progress.

				const layerProgress = { percentage: 0, count: 0 };
				for (const progress of Object.values(state.layerProgress)) {
					layerProgress.percentage += progress;
					layerProgress.count += 1;
				}

				// Allocate 25% of total progress to the "fingerprinting" stage
				// and the rest to the actual computation of the delta.
				let percentage = 25 * state.fingerprintingProgress;
				if (layerProgress.count > 0) {
					percentage += (75 * layerProgress.percentage) / layerProgress.count;
				}
				percentage = Math.round(percentage);

				onProgress({
					percentage,
					totalProgress: progressRenderer(percentage),
				});
			} catch (err) {
				this.checkProgressError(
					err as Error,
					`delta id=${id} status=${status}`,
				);
			}
		};
	}

	/**
	 * Return an image push progress event handler that wraps another, transforming
	 * the image push progress events to add some fields:
	 *   id, percentage, totalProgress
	 *
	 * @param onProgress Image push progress event handler to be wrapped
	 */
	pushProgress(
		onProgress: ProgressCallback, // ie. ProgressCallback<PushProgressEvent>
	): ProgressCallback<JSONMessage> {
		const progressRenderer = this.renderProgress;
		const progressTracker = new ProgressTracker(100 * 1024); // 100 KB
		let lastPercentage = 0;
		return (evt: any) => {
			let id;
			let status;
			try {
				({ id, status = '' } = evt);

				const pushMatch = /Image (.*) already pushed/.exec(status);

				id ??= pushMatch?.[1];

				if (status === 'Preparing') {
					progressTracker.addLayer(id);
				} else if (status === 'Pushing' && evt.progressDetail.current != null) {
					progressTracker.updateLayer(id, evt.progressDetail);
					// registry v2 statuses
				} else if (
					['Pushed', 'Layer already exists', 'Image already exists'].includes(
						status,
					) ||
					status.startsWith('Mounted from ')
				) {
					progressTracker.finishLayer(id);
					// registry v1 statuses
				} else if (
					pushMatch != null ||
					['Already exists', 'Image successfully pushed'].includes(status)
				) {
					progressTracker.finishLayer(id);
				}

				let percentage =
					status.search(/.+: digest: /) === 0 ||
					status.startsWith('Pushing tag for rev ')
						? 100
						: progressTracker.getProgress();

				percentage = lastPercentage = Math.max(percentage, lastPercentage);

				onProgress({
					...(evt as JSONMessage),
					id,
					percentage,
					totalProgress: progressRenderer(percentage),
				});
			} catch (err) {
				this.checkProgressError(err as Error, `push id=${id} status=${status}`);
			}
		};
	}
}

class BalenaProgressReporter extends ProgressReporter {
	/**
	 * Return an image pull progress event handler that wraps another, transforming
	 * the image pull progress events to add some fields:
	 *   percentage, downloadedPercentage, extractedPercentage, totalProgress
	 *
	 * @param onProgress Image pull progress event handler to be wrapped
	 */
	pullProgress(
		onProgress: ProgressCallback<PullProgressEvent>,
	): ProgressCallback<JSONMessage> {
		const progressRenderer = this.renderProgress;
		let lastPercentage = 0;
		return (evt: any) => {
			let id;
			try {
				({ id } = evt);

				if (id !== 'Total') {
					return;
				}

				let { current, total } = evt.progressDetail;

				// sanity check.
				if (isNaN(current)) {
					current = 0;
				}
				// The engine omits a total of 0, so a missing or non-positive total
				// is unknown: keep the last percentage rather than guessing one
				if (total > 0) {
					lastPercentage = Math.max(
						Math.min(Math.floor((current * 100) / total), 100),
						lastPercentage,
					);
				}
				const percentage = lastPercentage;

				onProgress({
					...(evt as JSONMessage),
					percentage,
					// balena-engine downloads and extracts layers at the same time,
					// so both stages share the same progress
					downloadedPercentage: percentage,
					extractedPercentage: percentage,
					totalProgress: progressRenderer(percentage),
				});
			} catch (err) {
				this.checkProgressError(err as Error, `balena pull id=${id}`);
			}
		};
	}
}

export interface DockerProgressOpts {
	docker: import('dockerode');
	// optional: cached result of dockerode's docker.version()
	dockerVersionObj?: EngineVersion;
}

export class DockerProgress {
	docker: import('dockerode');

	protected reporter?: ProgressReporter;
	protected engineVersion?: EngineVersion;
	private engineVersionPromise?: Promise<EngineVersion>;

	constructor(protected opts: DockerProgressOpts) {
		this.docker = opts.docker;
		this.engineVersion = opts.dockerVersionObj;
	}

	protected getProgressRenderer(
		stepCount = DEFAULT_PROGRESS_BAR_STEP_COUNT,
	): (percentage: number) => string {
		return (percentage: number) => $renderProgress(percentage, stepCount);
	}

	protected async getProgressReporter(): Promise<ProgressReporter> {
		if (this.reporter != null) {
			return this.reporter;
		}
		const renderer = this.getProgressRenderer();
		this.reporter = (await this.isBalenaEngine())
			? new BalenaProgressReporter(renderer)
			: new ProgressReporter(renderer);
		return this.reporter;
	}

	aggregateProgress(
		count: number,
		onProgress: ProgressCallback<AggregatedProgressEvent>,
	): ProgressCallback[] {
		const renderer = this.getProgressRenderer();
		const states = Array.from({ length: count }, () => ({
			percentage: 0,
		}));
		return states.map(
			(state, index) =>
				function (evt): void {
					// update current reporter state
					state.percentage = evt.percentage;
					// update totals
					const percentage = Math.floor(
						states.reduce((sum, s) => sum + s.percentage, 0) / count,
					);
					// update event
					evt.totalProgress = renderer(percentage);
					evt.percentage = percentage;
					// call callback with aggregate event
					onProgress(Object.assign(evt, { progressIndex: index }));
				},
		);
	}

	/** Pull docker image calling onProgress with extended progress info regularly */
	async pull(
		image: string,
		onProgress: ProgressCallback<PullProgressEvent>,
		options?: PullOptions,
	): Promise<string> {
		// Separate our own options so that they are not sent to the engine
		const { ignoreProgressErrorEvents, ...pullOptions } = options ?? {};
		const ignoreErrorEvents = !!ignoreProgressErrorEvents;
		const reporter = await this.getProgressReporter();
		const onEngineProgress = reporter.pullProgress(onProgress);
		const stream = await this.docker.pull(image, pullOptions);
		const hash = await awaitRegistryStream(
			stream,
			onEngineProgress,
			ignoreErrorEvents,
			'pull',
		);
		return hash;
	}

	/** Push docker image calling onProgress with extended progress info regularly */
	async push(
		image: string,
		onProgress: ProgressCallback, // ie. ProgressCallback<PushProgressEvent>
		options?: PushOptions,
	): Promise<string> {
		// Separate our own options so that they are not sent to the engine
		const { ignoreProgressErrorEvents, ...pushOptions } = options ?? {};
		const ignoreErrorEvents = !!ignoreProgressErrorEvents;
		const reporter = await this.getProgressReporter();
		const onEngineProgress = reporter.pushProgress(onProgress);
		const imageObj = this.docker.getImage(image);
		const stream = await imageObj.push(pushOptions as ImagePushOptions);
		const hash = await awaitRegistryStream(
			stream,
			onEngineProgress,
			ignoreErrorEvents,
			'push',
		);
		return hash;
	}

	/**
	 * Build docker image calling onProgress with extended progress info regularly,
	 * resolving with the ID of the built image (or an empty string if unknown)
	 */
	async build(
		// A tar stream/file path of the build context, or the directory and files
		// to include in it, as supported by dockerode
		context: NodeJS.ReadableStream | string | ImageBuildContext,
		onProgress: ProgressCallback<BuildProgressEvent>,
		options?: BuildOptions,
	): Promise<string> {
		// Separate our own options so that they are not sent to the engine, and
		// work on a copy of the rest as both we and dockerode modify them (eg.
		// removing `authconfig`/`registryconfig`/`abortSignal` or stringifying
		// `cachefrom`), which would otherwise break reusing the same options, eg.
		// for a retry
		const { ignoreProgressErrorEvents, ...buildOptions } = options ?? {};
		const ignoreErrorEvents = !!ignoreProgressErrorEvents;

		// Authconfig is not supported by docker `/build` endpoint but we support
		// it here to provide a common interface with the `pull()` method
		if (buildOptions.authconfig) {
			let serverAuthConfig: RegistryConfig | undefined;
			if (
				'serveraddress' in buildOptions.authconfig &&
				buildOptions.authconfig.serveraddress
			) {
				const { serveraddress, ...authconfig } = buildOptions.authconfig;
				serverAuthConfig = { [serveraddress]: authconfig } as RegistryConfig;
			}
			buildOptions.registryconfig = {
				...serverAuthConfig,
				// Override with registryconfig if it the same serveraddress
				// is used in both options
				...buildOptions.registryconfig,
			};

			delete buildOptions.authconfig;
		}

		const reporter = await this.getProgressReporter();
		const onEngineProgress = reporter.buildProgress(onProgress);
		const stream = await this.docker.buildImage(context, buildOptions);
		const hash = await awaitRegistryStream(
			stream,
			onEngineProgress,
			ignoreErrorEvents,
			'build',
		);

		return hash;
	}

	async makeDeltaProgressReporter(
		onProgress: ProgressCallback<DeltaProgressEvent>,
	): Promise<ProgressCallback<JSONMessage>> {
		const reporter = await this.getProgressReporter();
		return reporter.deltaProgress(onProgress);
	}

	async isBalenaEngine(): Promise<boolean> {
		if (!this.engineVersion) {
			// optimization for simultaneous async calls to pull()
			// or push() with Promise.all(...)
			this.engineVersionPromise ??= this.docker.version();
			try {
				this.engineVersion = await this.engineVersionPromise;
			} finally {
				// Also clear it on failure, so that the next call can retry
				this.engineVersionPromise = undefined;
			}
		}
		return ['balena', 'balaena', 'balena-engine'].includes(
			this.engineVersion['Engine'] ?? '',
		);
	}
}
