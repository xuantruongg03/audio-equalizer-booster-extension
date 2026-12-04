/**
 * Zyno Audio Pro - Hybrid Auto-Genre Classifier (Metadata Context + Calibrated Audio DSP)
 *
 * Combines volume-invariant Web Audio FFT Band-RMS spectral distribution (Parseval energy via
 * unclipped getFloatFrequencyData with byte fallback), time-domain RMS envelope dip/transition
 * detection, and metadata context with multi-genre mix awareness.
 */

import { AI_GENRE_PROFILES, AI_GENRE_KEYWORDS, MULTI_GENRE_KEYWORDS } from '../constant.js';

function clamp01(val) {
    return val <= 0 ? 0 : val >= 1 ? 1 : val;
}

function rampUp(val, min, max) {
    if (max <= min) return val >= max ? 1 : 0;
    return clamp01((val - min) / (max - min));
}

function rampDown(val, min, max) {
    return 1 - rampUp(val, min, max);
}

function bell(val, center, halfWidth) {
    if (halfWidth <= 0) return 0;
    return clamp01(1 - Math.abs(val - center) / halfWidth);
}

export class AutoGenreClassifier {
    constructor(analyserNode, audioContext, onGenreChanged) {
        this.analyser = analyserNode;
        this.audioCtx = audioContext;
        this.onGenreChanged = onGenreChanged;

        this.enabled = false;
        this.currentGenre = null;
        this.currentTabTitle = '';
        this.intervalId = null;
        this.lastMetaMatched = false;
        this.lastConfidence = 0;

        // Track-Level Lock & Transition State
        this.isLocked = false;
        this.emaScores = {};
        this.fastEmaScores = {};
        this.smoothedFeatures = null;
        this.samplingTicks = 0;
        this.hysteresisCounter = 0;
        this.hysteresisCandidate = null;
        this.lockedDurationTicks = 0;
        this.singleTrackSwitches = 0;

        // Audio Dip & Silence Re-detection State ("lặn âm để chuyển bài")
        this.silenceTicks = 0;
        this.dipTicks = 0;
        this.inDip = false;
        this.sustainedRms = 0;
        this.preDipRms = 0;
        this.dipMinRms = Infinity;
        this.transitionedViaDip = false;

        // Metadata analysis cache
        this.metaInfo = { scores: {}, matchedGenres: [], isMultiGenreMix: false };
        this.isMultiGenreMix = false;

        // High-resolution FFT buffers (1024 bins from fftSize=2048)
        if (this.analyser && this.analyser.fftSize < 2048) {
            this.analyser.fftSize = 2048;
        }
        const binCount = this.analyser ? this.analyser.frequencyBinCount : 1024;
        this.fftBuffer = new Uint8Array(binCount);
        this.floatFftBuffer = new Float32Array(binCount);
        this.timeBuffer = new Uint8Array(binCount);
    }

    start() {
        if (this.intervalId) clearInterval(this.intervalId);
        this.enabled = true;
        this.currentGenre = null;
        this.resetEvaluationState();
        this.sustainedRms = 0;
        this.transitionedViaDip = false;

        // Reactive evaluation every 250ms
        this.intervalId = setInterval(() => this.evaluate(), 250);
        setTimeout(() => this.evaluate(false), 120);
        console.log('[AI Auto-EQ] Hybrid Genre Classifier started (250ms interval with Dip Re-detection)');
    }

    stop() {
        this.enabled = false;
        if (this.intervalId) {
            clearInterval(this.intervalId);
            this.intervalId = null;
        }
        this.currentGenre = null;
        this.lastMetaMatched = false;
        this.lastConfidence = 0;
        this.resetEvaluationState();
        this.sustainedRms = 0;
        this.transitionedViaDip = false;
        console.log('[AI Auto-EQ] Hybrid Genre Classifier stopped');
    }

    resetEvaluationState() {
        this.isLocked = false;
        this.emaScores = {};
        this.fastEmaScores = {};
        this.smoothedFeatures = null;
        this.samplingTicks = 0;
        this.hysteresisCounter = 0;
        this.hysteresisCandidate = null;
        this.lockedDurationTicks = 0;
        this.singleTrackSwitches = 0;
        this.silenceTicks = 0;
        this.dipTicks = 0;
        this.inDip = false;
        this.preDipRms = 0;
        this.dipMinRms = Infinity;
    }

    isGenericPlayerTitle(title) {
        if (!title) return true;
        return /^(youtube(?:\s*music)?|spotify(?:\s*[-–—]\s*web\s*player(?:\s*:\s*.*)?)?|soundcloud|zing\s*mp3|nhaccuatui|apple\s*music|tidal)$/i.test(title.trim());
    }

    setTabTitle(title) {
        if (typeof title === 'string' && title.trim()) {
            const cleaned = this.cleanTitle(title);
            if (!cleaned || (this.currentTabTitle && this.isGenericPlayerTitle(cleaned))) {
                return;
            }
            if (cleaned !== this.currentTabTitle) {
                this.currentTabTitle = cleaned;
                this.metaInfo = this.analyzeMetadata(cleaned);
                this.isMultiGenreMix = this.metaInfo.isMultiGenreMix;

                this.resetEvaluationState();
                this.sustainedRms = 0;
                this.transitionedViaDip = false;

                console.log('[AI Auto-EQ] New track detected, unlocking for fresh evaluation:', cleaned, `(MultiMix: ${this.isMultiGenreMix})`);
                if (this.enabled) {
                    setTimeout(() => this.evaluate(false), 120);
                }
            }
        }
    }

    cleanTitle(title) {
        if (!title) return '';
        return title
            .replace(/^[\s\u25B6\u25B8\u25BA\u25C0\u25C4\u25A0\u23F5\u23F8\u23F9\u275A\u275B\u2502\u2503|►▶▷❚⏸🔊🔈♬🎵\-\s]+/g, '')
            .replace(/^\s*[\(\[]\d+\+?[\)\]]\s*/g, '')
            .replace(/^[\s\u25B6\u25B8\u25BA\u25C0\u25C4\u25A0\u23F5\u23F8\u23F9\u275A\u275B\u2502\u2503|►▶▷❚⏸🔊🔈♬🎵\-\s]+/g, '')
            .replace(/\s*[-|–—]\s*(YouTube(?:\s*Music)?|Spotify|SoundCloud|Zing\s*MP3|Nhaccuatui|Apple\s*Music|Tidal)\s*$/i, '')
            .replace(/\s+/g, ' ')
            .trim();
    }

    evaluate(force = false) {
        if (!this.enabled || !this.analyser || !this.audioCtx) {
            return;
        }

        if (this.audioCtx.state === 'suspended') {
            this.audioCtx.resume().catch(() => {});
        }
        if (this.audioCtx.state !== 'running') {
            return;
        }

        // 1. Read time-domain + frequency-domain (prefer unclipped float dBFS when available)
        this.analyser.getByteTimeDomainData(this.timeBuffer);
        const useFloatFft = typeof this.analyser.getFloatFrequencyData === 'function';
        if (useFloatFft) {
            this.analyser.getFloatFrequencyData(this.floatFftBuffer);
        } else {
            this.analyser.getByteFrequencyData(this.fftBuffer);
        }

        const f = this.extractAcousticFeatures(
            useFloatFft ? this.floatFftBuffer : this.fftBuffer,
            this.timeBuffer,
            useFloatFft
        );

        // =========================================================================
        // SILENCE & AUDIO DIP DETECTION ("Lặn âm để chuyển bài")
        // =========================================================================
        const isHardSilence = (f.rms < 0.004 && f.totalBandEnergy < 0.002) || f.peakDb <= -88 || f.totalBandEnergy < 0.001;
        const dipTicksRequired = this.isMultiGenreMix ? 2 : 3;
        const relativeDipThreshold = Math.max(0.010, this.sustainedRms * 0.16);
        const isSoftDip = !isHardSilence && this.isLocked && this.lockedDurationTicks >= 4 &&
            this.sustainedRms >= 0.035 && f.rms < relativeDipThreshold;

        const recoveryThreshold = Math.max(0.025, (this.preDipRms || this.sustainedRms || 0.05) * 0.42);
        const recoveredFromDip = !isHardSilence && (
            f.rms >= recoveryThreshold ||
            (this.dipMinRms < Infinity && f.rms >= Math.max(0.028, this.dipMinRms * 2.5))
        );

        if (isHardSilence) {
            this.silenceTicks++;
            this.dipTicks++;
            if (this.dipTicks === 1) {
                this.preDipRms = this.sustainedRms || f.rms;
            }
            this.dipMinRms = Math.min(this.dipMinRms, f.rms);

            if (this.dipTicks >= dipTicksRequired) {
                this.inDip = true;
            }
            if (this.silenceTicks >= 6 && this.isLocked) {
                this.isLocked = false;
                this.samplingTicks = 0;
                this.hysteresisCounter = 0;
                this.hysteresisCandidate = null;
                this.emaScores = {};
                this.fastEmaScores = {};
                this.smoothedFeatures = null;
                this.transitionedViaDip = true;
            }
            return;
        }

        this.silenceTicks = 0;

        if (isSoftDip || (this.inDip && !recoveredFromDip)) {
            this.dipTicks++;
            if (this.dipTicks === 1) {
                this.preDipRms = this.sustainedRms || f.rms;
            }
            this.dipMinRms = Math.min(this.dipMinRms, f.rms);

            if (this.dipTicks >= dipTicksRequired) {
                this.inDip = true;
            }

            // Guard: permanent player volume reduction (>3s steady low audio) adapts baseline
            if (this.dipTicks >= 12 && f.rms >= 0.014) {
                this.sustainedRms = f.rms;
                this.inDip = false;
                this.dipTicks = 0;
                this.dipMinRms = Infinity;
            } else {
                return;
            }
        } else if (this.inDip && recoveredFromDip) {
            console.log(`[AI Auto-EQ] Audio dip recovery detected (pre=${this.preDipRms.toFixed(3)}, min=${this.dipMinRms.toFixed(3)}, now=${f.rms.toFixed(3)}) -> Re-evaluating genre`);
            this.isLocked = false;
            this.samplingTicks = 0;
            this.hysteresisCounter = 0;
            this.hysteresisCandidate = null;
            this.lockedDurationTicks = 0;
            this.emaScores = {};
            this.fastEmaScores = {};
            this.smoothedFeatures = null;
            this.transitionedViaDip = true;
            this.sustainedRms = f.rms;
            this.inDip = false;
            this.dipTicks = 0;
            this.dipMinRms = Infinity;
        } else {
            this.dipTicks = 0;
            this.dipMinRms = Infinity;
            if (f.rms >= 0.015) {
                this.sustainedRms = this.sustainedRms === 0 ? f.rms : (this.sustainedRms * 0.88 + f.rms * 0.12);
            }
        }

        // Smooth instantaneous 42.6ms spectral snapshots to prevent single-beat transient spikes
        const featAlpha = (!this.isLocked || this.isMultiGenreMix) ? 0.55 : 0.25;
        if (!this.smoothedFeatures) {
            this.smoothedFeatures = { ...f };
        } else {
            const smoothKeys = ['subBass', 'bass', 'lowMid', 'mid', 'presence', 'treble', 'crest', 'centroid'];
            for (const k of smoothKeys) {
                this.smoothedFeatures[k] = this.smoothedFeatures[k] * (1 - featAlpha) + f[k] * featAlpha;
            }
            this.smoothedFeatures.rms = f.rms;
            this.smoothedFeatures.peakDb = f.peakDb;
            this.smoothedFeatures.totalBandEnergy = f.totalBandEnergy;
        }

        // 2. Score based on Audio FFT Acoustic Dynamics
        const fftScores = this.scoreFft(this.smoothedFeatures);

        // 3. Metadata Context
        const metaScores = this.metaInfo.scores || {};
        const hasMetaMatch = Object.values(metaScores).some(s => s > 0);
        const acousticOnlyMode = this.isMultiGenreMix || this.transitionedViaDip;

        // 4. Hybrid Fusion with Dual EMA
        const allGenres = Object.keys(AI_GENRE_PROFILES);
        const slowAlpha = this.isLocked ? 0.15 : 0.28;
        const fastAlpha = 0.38;

        for (const genre of allGenres) {
            const metaS = metaScores[genre] || 0;
            const fftS = fftScores[genre] || 0;

            let combined;
            if (acousticOnlyMode) {
                const tieBreaker = (this.isMultiGenreMix && metaS > 0) ? 0.04 * metaS : 0;
                combined = Math.min(0.95, fftS + tieBreaker);
            } else if (hasMetaMatch) {
                combined = metaS > 0
                    ? (0.55 * metaS) + (0.45 * fftS)
                    : (0.55 * fftS);
            } else {
                combined = Math.min(0.92, fftS);
            }

            this.emaScores[genre] = this.emaScores[genre] === undefined
                ? combined
                : (this.emaScores[genre] * (1 - slowAlpha) + combined * slowAlpha);

            this.fastEmaScores[genre] = this.fastEmaScores[genre] === undefined
                ? combined
                : (this.fastEmaScores[genre] * (1 - fastAlpha) + combined * fastAlpha);
        }

        let bestGenre = 'kpop_vpop';
        let highestConfidence = -1;
        for (const genre of allGenres) {
            const s = this.emaScores[genre];
            if (s > highestConfidence) {
                highestConfidence = s;
                bestGenre = genre;
            }
        }

        const metaMatched = !acousticOnlyMode && Boolean(metaScores[bestGenre] > 0);

        // =========================================================================
        // CASE A: ACQUISITION PHASE
        // =========================================================================
        if (!this.isLocked) {
            this.samplingTicks++;

            const minTicksRequired = acousticOnlyMode ? 3 : (metaMatched ? 3 : 4);
            const canLock = this.samplingTicks >= minTicksRequired || (force && this.samplingTicks >= 2);
            const minConfidence = this.samplingTicks >= 6 ? 0.22 : 0.30;

            if (canLock && highestConfidence >= minConfidence) {
                // On a single-track video (not a mix), a brief pause/dip inside the same song should
                // only override metadata when post-dip acoustics strongly contradict the title's genre.
                let finalGenre = bestGenre;
                let finalConfidence = highestConfidence;
                let finalMetaMatched = metaMatched;

                if (!this.isMultiGenreMix && this.transitionedViaDip && hasMetaMatch) {
                    let metaBestGenre = null;
                    let metaBestScore = -1;
                    for (const [g, ms] of Object.entries(metaScores)) {
                        if (ms > metaBestScore) {
                            metaBestScore = ms;
                            metaBestGenre = g;
                        }
                    }
                    if (metaBestGenre) {
                        const bestAcoustic = fftScores[bestGenre] || 0;
                        const metaAcoustic = fftScores[metaBestGenre] || 0;
                        if (bestGenre === metaBestGenre || (bestAcoustic - metaAcoustic) < 0.30 || bestAcoustic < 0.50) {
                            finalGenre = metaBestGenre;
                            finalMetaMatched = true;
                            this.transitionedViaDip = false;
                            finalConfidence = Math.max(highestConfidence, 0.55 * metaBestScore + 0.45 * metaAcoustic);
                        }
                    }
                }

                const changed = finalGenre !== this.currentGenre;
                this.currentGenre = finalGenre;
                this.isLocked = true;
                this.lockedDurationTicks = 0;
                this.hysteresisCounter = 0;
                this.hysteresisCandidate = null;
                this.singleTrackSwitches = 0;
                this.lastMetaMatched = finalMetaMatched;
                this.lastConfidence = finalConfidence;

                const profile = AI_GENRE_PROFILES[finalGenre];
                console.log(`[AI Auto-EQ] Track Locked on: ${profile.name} (Confidence: ${(finalConfidence * 100).toFixed(0)}%, Meta: ${finalMetaMatched}, MixMode: ${this.isMultiGenreMix || this.transitionedViaDip})`);

                if (changed && this.enabled && typeof this.onGenreChanged === 'function') {
                    this.onGenreChanged({
                        genre: finalGenre,
                        profile,
                        confidence: finalConfidence,
                        metaMatched: finalMetaMatched,
                        isMultiGenreMix: this.isMultiGenreMix
                    });
                }
            }
            return;
        }

        // =========================================================================
        // CASE B: TRACK LOCKED (Stable single-track lock + Multi-genre mix switcher)
        // =========================================================================
        this.lockedDurationTicks++;

        // Single track with metadata anchor stays locked (only title change or real dip unlocks)
        if (!this.isMultiGenreMix && this.lastMetaMatched && !this.transitionedViaDip) {
            this.hysteresisCounter = 0;
            this.hysteresisCandidate = null;
            return;
        }

        const scorePool = this.isMultiGenreMix ? this.fastEmaScores : this.emaScores;
        let candidateGenre = this.currentGenre;
        let candidateScore = -1;
        for (const genre of allGenres) {
            const s = scorePool[genre] || 0;
            if (s > candidateScore) {
                candidateScore = s;
                candidateGenre = genre;
            }
        }
        const currentScore = scorePool[this.currentGenre] || 0;
        const scoreDiff = candidateScore - currentScore;

        const switchThreshold = this.isMultiGenreMix
            ? 0.22
            : (this.singleTrackSwitches === 0 ? 0.38 : 0.55);
        const requiredHysteresis = this.isMultiGenreMix
            ? 10
            : (this.singleTrackSwitches === 0 ? 48 : 120);

        if (candidateGenre !== this.currentGenre && scoreDiff >= switchThreshold) {
            if (this.hysteresisCandidate === candidateGenre) {
                this.hysteresisCounter++;
            } else {
                this.hysteresisCandidate = candidateGenre;
                this.hysteresisCounter = 1;
            }

            if (this.hysteresisCounter >= requiredHysteresis) {
                console.log(`[AI Auto-EQ] ${this.isMultiGenreMix ? 'Continuous mix' : 'Long-term'} shift detected: ${this.currentGenre} -> ${candidateGenre}`);
                this.currentGenre = candidateGenre;
                this.hysteresisCounter = 0;
                this.hysteresisCandidate = null;
                this.lockedDurationTicks = 0;
                if (!this.isMultiGenreMix) {
                    this.singleTrackSwitches++;
                }
                this.lastMetaMatched = !acousticOnlyMode && Boolean(metaScores[candidateGenre] > 0);
                this.lastConfidence = candidateScore;
                const profile = AI_GENRE_PROFILES[candidateGenre];

                if (this.enabled && typeof this.onGenreChanged === 'function') {
                    this.onGenreChanged({
                        genre: candidateGenre,
                        profile,
                        confidence: candidateScore,
                        metaMatched: this.lastMetaMatched,
                        isMultiGenreMix: this.isMultiGenreMix
                    });
                }
            }
        } else {
            this.hysteresisCounter = Math.max(0, this.hysteresisCounter - 1);
            if (this.hysteresisCounter === 0) {
                this.hysteresisCandidate = null;
            }
        }
    }

    /**
     * Bin-Count-Invariant & Volume-Invariant Band-RMS Feature Extraction
     * Integrates linear power across FFT bins per octave band (Parseval RMS) rather than averaging
     * across wildly unequal bin counts (2 bins subBass vs 341 bins treble).
     */
    extractAcousticFeatures(fftData, timeBuffer, isFloatDb = false) {
        const binCount = fftData.length;
        const sampleRate = (this.audioCtx && this.audioCtx.sampleRate) ? this.audioCtx.sampleRate : 48000;
        const binWidth = sampleRate / (binCount * 2);
        const minDb = (this.analyser && typeof this.analyser.minDecibels === 'number') ? this.analyser.minDecibels : -100;
        const maxDb = (this.analyser && typeof this.analyser.maxDecibels === 'number') ? this.analyser.maxDecibels : -30;
        const dbSpan = Math.max(10, maxDb - minDb);

        // 1. Time-Domain RMS Audio Intensity & Crest Factor
        let sumSq = 0;
        let peakAmp = 0;
        const tLen = timeBuffer.length;
        for (let i = 0; i < tLen; i++) {
            const s = (timeBuffer[i] - 128) / 128.0;
            sumSq += s * s;
            const abs = Math.abs(s);
            if (abs > peakAmp) peakAmp = abs;
        }
        const rms = Math.sqrt(sumSq / tLen);
        const crestFactor = rms > 0.002 ? (peakAmp / rms) : 1.0;

        // 2. Find global peak dB across audible bins (20Hz - 14.5kHz) for volume-invariance
        const minBin = Math.max(1, Math.floor(20 / binWidth));
        const maxBin = Math.min(binCount - 1, Math.ceil(14500 / binWidth));
        let peakDb = -120;
        for (let i = minBin; i <= maxBin; i++) {
            const db = isFloatDb
                ? fftData[i]
                : (minDb + (fftData[i] / 255) * dbSpan);
            if (Number.isFinite(db) && db > peakDb) {
                peakDb = db;
            }
        }

        // 3. 6 Psychoacoustic Octave Bands using Parseval Band-RMS
        const bands = [
            { name: 'subBass', min: 20, max: 65, center: 45, tilt: 1.0 },
            { name: 'bass', min: 65, max: 250, center: 150, tilt: 1.0 },
            { name: 'lowMid', min: 250, max: 600, center: 400, tilt: 1.05 },
            { name: 'mid', min: 600, max: 2500, center: 1400, tilt: 1.12 },
            { name: 'presence', min: 2500, max: 6500, center: 4000, tilt: 1.25 },
            { name: 'treble', min: 6500, max: 14500, center: 9500, tilt: 1.35 }
        ];

        const bandEnergies = {};
        let totalBandRms = 0;
        let totalAbsPower = 0;
        let weightedFreq = 0;
        const gateDb = Math.max(-92, peakDb - 48);

        for (const b of bands) {
            let relPowerSum = 0;
            let absPowerSum = 0;

            if (peakDb > -88) {
                for (let i = minBin; i <= maxBin; i++) {
                    const freq = i * binWidth;
                    if (freq >= b.min && freq < b.max) {
                        const db = isFloatDb
                            ? fftData[i]
                            : (minDb + (fftData[i] / 255) * dbSpan);
                        if (!Number.isFinite(db) || db < gateDb) continue;

                        relPowerSum += Math.pow(10, Math.max(-48, db - peakDb) / 10);
                        absPowerSum += Math.pow(10, Math.max(-96, db) / 10);
                    }
                }
            }

            // Band RMS amplitude * subtle psychoacoustic tilt
            const bandRms = Math.sqrt(relPowerSum) * b.tilt;
            bandEnergies[b.name] = bandRms;
            totalBandRms += bandRms;
            totalAbsPower += absPowerSum;
            weightedFreq += b.center * bandRms;
        }

        const safeTotal = Math.max(1e-6, totalBandRms);
        const ratios = {};
        for (const b of bands) {
            ratios[b.name] = bandEnergies[b.name] / safeTotal;
        }

        return {
            rms,
            crest: crestFactor,
            peakDb,
            totalBandEnergy: Math.sqrt(totalAbsPower),
            centroid: totalBandRms > 1e-6 ? (weightedFreq / totalBandRms) : 1000,
            ...ratios
        };
    }

    /**
     * Smooth Continuous Acoustic Heuristic Classifier
     */
    scoreFft(f) {
        const lowEnd = f.subBass + f.bass;
        const vocalMid = f.lowMid + f.mid;
        const highEnd = f.presence + f.treble;
        const subToBass = f.subBass / Math.max(0.02, f.bass);
        const midToLowMid = f.mid / Math.max(0.02, f.lowMid);

        // 1. Cinema / Podcast: Speech core in mid, negligible sub-bass & minimal highs, low bass
        const cinema_podcast =
            0.32 * rampUp(f.mid, 0.36, 0.62) +
            0.22 * rampUp(midToLowMid, 1.30, 2.50) +
            0.20 * rampDown(lowEnd, 0.08, 0.22) +
            0.16 * rampDown(f.subBass, 0.015, 0.08) +
            0.10 * rampDown(f.treble, 0.03, 0.12);

        // 2. Super Bass Boosted: Overwhelming low-end (>54%) and suppressed highs
        const bass_boost =
            0.40 * rampUp(lowEnd, 0.50, 0.80) +
            0.28 * rampDown(highEnd, 0.10, 0.28) +
            0.18 * rampUp(lowEnd - f.mid, 0.28, 0.60) +
            0.14 * rampUp(f.subBass, 0.14, 0.36);

        // 3. Drill / 808 Trap: Deep sub-bass exceeding mid-bass + scooped low-mid + crisp hi-hats
        const drill =
            0.32 * rampUp(f.subBass, 0.20, 0.45) +
            0.26 * rampUp(subToBass, 1.15, 2.40) +
            0.22 * rampUp(highEnd, 0.12, 0.34) +
            0.20 * rampDown(f.lowMid, 0.03, 0.14);

        // 4. EDM / Vinahouse: Punchy kick bass (65-250Hz) + bright highs + scooped mid/low-mid (V-shape)
        const edm_remix =
            0.30 * rampUp(f.bass, 0.16, 0.34) +
            0.26 * rampUp(highEnd, 0.26, 0.48) +
            0.18 * rampDown(subToBass, 0.85, 1.45) +
            0.14 * rampDown(f.mid, 0.16, 0.38) +
            0.12 * rampUp(f.crest, 2.0, 3.4);

        // 5. Acoustic & Ballad: Warm low-mid & mid chords/vocals, low sub-bass, soft treble
        const acoustic_ballad =
            0.32 * rampUp(f.lowMid, 0.18, 0.34) +
            0.24 * rampUp(vocalMid, 0.48, 0.76) +
            0.20 * rampDown(f.subBass, 0.03, 0.12) +
            0.14 * rampDown(f.treble, 0.06, 0.18) +
            0.10 * rampDown(f.centroid, 1300, 2800);

        // 6. Rock & Heavy Metal: Aggressive mid + presence wall of guitars + solid bass + compressed crest
        const rock_metal =
            0.30 * rampUp(f.mid + f.presence, 0.40, 0.66) +
            0.26 * rampUp(f.presence, 0.20, 0.36) +
            0.16 * rampUp(f.bass, 0.09, 0.22) +
            0.14 * rampDown(f.subBass, 0.04, 0.14) +
            0.14 * rampDown(f.crest, 2.0, 3.2);

        // 7. K-Pop & V-Pop: Clear lead vocal (mid >= bass) + crisp presence + modern pop kick
        const kpop_vpop =
            0.28 * rampUp(f.mid, 0.26, 0.44) +
            0.22 * rampUp(f.presence, 0.14, 0.28) +
            0.20 * bell(lowEnd, 0.24, 0.15) +
            0.16 * rampUp(f.mid / Math.max(0.05, f.bass), 1.00, 1.80) +
            0.14 * rampDown(f.lowMid, 0.08, 0.20);

        return {
            cinema_podcast: clamp01(cinema_podcast * (1 - 0.65 * rampUp(f.subBass, 0.10, 0.16))),
            bass_boost: clamp01(bass_boost * (1 - 0.65 * rampUp(highEnd, 0.25, 0.33))),
            drill: clamp01(drill * (0.35 + 0.65 * rampUp(f.subBass, 0.10, 0.18))),
            edm_remix: clamp01(edm_remix * (0.40 + 0.60 * rampUp(f.bass, 0.08, 0.14))),
            acoustic_ballad: clamp01(acoustic_ballad * (1 - 0.65 * rampUp(f.subBass, 0.12, 0.18))),
            rock_metal: clamp01(rock_metal * (0.40 + 0.60 * rampUp(f.presence, 0.11, 0.17))),
            kpop_vpop: clamp01(kpop_vpop)
        };
    }

    /**
     * Analyze Metadata Context including Multi-Genre Mix detection
     */
    analyzeMetadata(title) {
        const scores = this.scoreMetadata(title);
        const matchedGenres = Object.keys(scores).filter(g => scores[g] > 0);
        const normalized = ' ' + this.normalizeText(title) + ' ';

        let hasMixIndicator = false;
        for (const kw of MULTI_GENRE_KEYWORDS) {
            const normKw = this.normalizeText(kw);
            if (!normKw) continue;
            const regex = new RegExp(`(?:^|\\s)${this.escapeRegex(normKw)}(?:\\s|$)`, 'i');
            if (regex.test(normalized)) {
                hasMixIndicator = true;
                break;
            }
        }

        return {
            scores,
            matchedGenres,
            isMultiGenreMix: hasMixIndicator || matchedGenres.length >= 2
        };
    }

    /**
     * NLP Metadata Context Extraction from Title using Strict Word Boundaries
     */
    scoreMetadata(title) {
        const scores = {};
        if (!title) return scores;

        const normalized = ' ' + this.normalizeText(title) + ' ';

        for (const [genre, keywords] of Object.entries(AI_GENRE_KEYWORDS)) {
            for (const kw of keywords) {
                const normKw = this.normalizeText(kw);
                if (!normKw) continue;
                const regex = new RegExp(`(?:^|\\s)${this.escapeRegex(normKw)}(?:\\s|$)`, 'i');
                if (regex.test(normalized)) {
                    scores[genre] = (scores[genre] || 0) + 0.90;
                    break;
                }
            }
            if (scores[genre]) {
                scores[genre] = Math.min(1.0, scores[genre]);
            }
        }

        return scores;
    }

    normalizeText(str) {
        if (!str) return '';
        return str
            .toLowerCase()
            .replace(/đ/g, 'd')
            .replace(/Đ/g, 'd')
            .normalize('NFD')
            .replace(/[\u0300-\u036f]/g, '')
            .replace(/[^\w\s]/g, ' ')
            .replace(/\s+/g, ' ')
            .trim();
    }

    escapeRegex(str) {
        return str.replace(/[-/\\^$*+?.()|[\]{}]/g, '\\$&');
    }
}
