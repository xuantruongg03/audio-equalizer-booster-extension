import test from 'node:test';
import assert from 'node:assert/strict';
import { AutoGenreClassifier } from '../offscreen/autoGenreClassifier.js';
import { AI_GENRE_PROFILES } from '../constant.js';

/**
 * Realistic Web Audio AnalyserNode + AudioContext mock at 48kHz (fftSize=2048, 1024 bins).
 * Distributes each band's physical RMS amplitude across its FFT bins per Parseval's theorem,
 * matching real Chrome AnalyserNode behavior (both getFloatFrequencyData & getByteFrequencyData).
 */
function createMockAudioHarness({ useFloatApi = true, maxDecibels = -6 } = {}) {
    const sampleRate = 48000;
    const binCount = 1024;
    const binWidth = sampleRate / (binCount * 2); // 23.4375 Hz

    let currentFloatFft = new Float32Array(binCount).fill(-120);
    let currentByteFft = new Uint8Array(binCount);
    let currentTime = new Uint8Array(binCount).fill(128);

    const minDecibels = -100;
    const dbSpan = maxDecibels - minDecibels;

    const analyser = {
        fftSize: 2048,
        frequencyBinCount: binCount,
        minDecibels,
        maxDecibels,
        getByteFrequencyData(out) {
            out.set(currentByteFft);
        },
        getByteTimeDomainData(out) {
            out.set(currentTime);
        }
    };

    if (useFloatApi) {
        analyser.getFloatFrequencyData = (out) => {
            out.set(currentFloatFft);
        };
    }

    const audioCtx = {
        state: 'running',
        sampleRate,
        currentTime: 0,
        resume: async () => {}
    };

    function dbToByte(db) {
        const clamped = Math.max(minDecibels, Math.min(maxDecibels, db));
        return Math.round(((clamped - minDecibels) / dbSpan) * 255);
    }

    /**
     * Synthesize FFT bins from physical per-band RMS amplitudes (total band power = bandRms^2).
     */
    function setSignal({
        rms = 0.16,
        crest = 2.5,
        sub = 0.01,
        bass = 0.01,
        lowMid = 0.01,
        mid = 0.01,
        presence = 0.01,
        treble = 0.01,
        volumeScale = 1.0
    }) {
        const bandDefs = [
            { min: 20, max: 65, val: sub * volumeScale },
            { min: 65, max: 250, val: bass * volumeScale },
            { min: 250, max: 600, val: lowMid * volumeScale },
            { min: 600, max: 2500, val: mid * volumeScale },
            { min: 2500, max: 6500, val: presence * volumeScale },
            { min: 6500, max: 14500, val: treble * volumeScale }
        ];

        const floatFft = new Float32Array(binCount).fill(-120);
        const byteFft = new Uint8Array(binCount);

        for (const band of bandDefs) {
            const matchingBins = [];
            for (let i = 1; i < binCount; i++) {
                const f = i * binWidth;
                if (f >= band.min && f < band.max) {
                    matchingBins.push(i);
                }
            }
            if (matchingBins.length === 0) continue;

            // Total band power = val^2 spread across bins (Parseval)
            const totalPower = Math.max(1e-12, band.val * band.val);
            const perBinPower = totalPower / matchingBins.length;
            const db = 10 * Math.log10(perBinPower);

            for (const i of matchingBins) {
                floatFft[i] = db;
                byteFft[i] = dbToByte(db);
            }
        }

        currentFloatFft = floatFft;
        currentByteFft = byteFft;

        const effectiveRms = rms * volumeScale;
        const time = new Uint8Array(binCount);
        const peak = Math.min(0.99, effectiveRms * crest);
        const peakCount = Math.max(4, Math.floor(binCount / (crest * crest * 2)));
        const bodyAmp = Math.sqrt(Math.max(0, (effectiveRms * effectiveRms * binCount - peakCount * peak * peak) / Math.max(1, binCount - peakCount)));

        for (let i = 0; i < binCount; i++) {
            const sign = (i % 2 === 0) ? 1 : -1;
            const amp = (i < peakCount) ? peak : bodyAmp;
            const sample = Math.max(-1, Math.min(1, sign * amp));
            time[i] = Math.round(128 + sample * 127);
        }
        currentTime = time;
    }

    function setSilence() {
        currentFloatFft = new Float32Array(binCount).fill(-120);
        currentByteFft = new Uint8Array(binCount);
        currentTime = new Uint8Array(binCount).fill(128);
    }

    return { analyser, audioCtx, setSignal, setSilence };
}

// Realistic Band-RMS acoustic fixtures matching Chrome AnalyserNode measurements
const ACOUSTIC_FIXTURES = {
    drill: {
        rms: 0.35,
        crest: 2.2,
        sub: 0.52,      // Dominant 808 sub-bass
        bass: 0.12,     // Lower regular bass
        lowMid: 0.02,   // Scooped low-mids
        mid: 0.08,
        presence: 0.06,
        treble: 0.22    // Crisp hi-hats
    },
    edm_remix: {
        rms: 0.30,
        crest: 3.1,
        sub: 0.08,
        bass: 0.32,     // Punchy kick
        lowMid: 0.04,
        mid: 0.07,
        presence: 0.20,
        treble: 0.22
    },
    bass_boost: {
        rms: 0.45,
        crest: 2.0,
        sub: 0.44,      // Overwhelming sub + bass
        bass: 0.46,
        lowMid: 0.03,
        mid: 0.03,
        presence: 0.01,
        treble: 0.01
    },
    kpop_vpop: {
        rms: 0.22,
        crest: 2.4,
        sub: 0.02,
        bass: 0.14,     // Clean pop beat
        lowMid: 0.05,
        mid: 0.26,      // Clear lead vocal
        presence: 0.14,
        treble: 0.05
    },
    acoustic_ballad: {
        rms: 0.18,
        crest: 2.0,
        sub: 0.005,
        bass: 0.12,
        lowMid: 0.22,   // Warm guitar/piano body
        mid: 0.20,
        presence: 0.04,
        treble: 0.01
    },
    rock_metal: {
        rms: 0.30,
        crest: 1.85,    // Compressed distorted guitar wall
        sub: 0.02,
        bass: 0.16,
        lowMid: 0.08,
        mid: 0.22,
        presence: 0.26, // Guitar bite & snare
        treble: 0.10
    },
    cinema_podcast: {
        rms: 0.14,
        crest: 2.6,
        sub: 0.002,
        bass: 0.03,
        lowMid: 0.10,
        mid: 0.25,      // Speech formants
        presence: 0.03,
        treble: 0.005
    }
};

function runTicks(classifier, count) {
    for (let i = 0; i < count; i++) {
        classifier.evaluate(false);
    }
}

test('Baseline Acoustic Classification for all 7 genres without metadata (Float FFT)', () => {
    for (const [expectedGenre, fixture] of Object.entries(ACOUSTIC_FIXTURES)) {
        const { analyser, audioCtx, setSignal } = createMockAudioHarness({ useFloatApi: true });
        const events = [];
        const classifier = new AutoGenreClassifier(analyser, audioCtx, (res) => events.push(res));
        classifier.enabled = true;

        setSignal(fixture);
        runTicks(classifier, 8);

        assert.equal(
            classifier.currentGenre,
            expectedGenre,
            `Expected pure FFT classification for ${expectedGenre}, got ${classifier.currentGenre}`
        );
        assert.ok(events.length >= 1, `Expected genre change event for ${expectedGenre}`);
    }
});

test('Byte-FFT fallback classification works when getFloatFrequencyData is absent', () => {
    for (const [expectedGenre, fixture] of Object.entries(ACOUSTIC_FIXTURES)) {
        const { analyser, audioCtx, setSignal } = createMockAudioHarness({ useFloatApi: false });
        const classifier = new AutoGenreClassifier(analyser, audioCtx, () => {});
        classifier.enabled = true;

        setSignal(fixture);
        runTicks(classifier, 8);

        assert.equal(
            classifier.currentGenre,
            expectedGenre,
            `Expected byte-fallback classification for ${expectedGenre}, got ${classifier.currentGenre}`
        );
    }
});

test('Volume-invariant acoustic classification at -14dB lower playback level', () => {
    for (const [expectedGenre, fixture] of Object.entries(ACOUSTIC_FIXTURES)) {
        const { analyser, audioCtx, setSignal } = createMockAudioHarness({ useFloatApi: true });
        const classifier = new AutoGenreClassifier(analyser, audioCtx, () => {});
        classifier.enabled = true;

        setSignal({
            ...fixture,
            volumeScale: 0.20 // -14 dB playback level
        });
        runTicks(classifier, 8);

        assert.equal(
            classifier.currentGenre,
            expectedGenre,
            `Expected quiet (-14dB) classification for ${expectedGenre}, got ${classifier.currentGenre}`
        );
    }
});

test('Multi-genre mix: Re-detects genre after soft audio dip (lặn âm chuyển bài) even with compilation title', () => {
    const { analyser, audioCtx, setSignal } = createMockAudioHarness();
    const transitions = [];
    const classifier = new AutoGenreClassifier(analyser, audioCtx, (res) => {
        transitions.push(res.genre);
    });
    classifier.enabled = true;
    classifier.setTabTitle('Liên Khúc Tổng Hợp Nhiều Thể Loại - Mashup Ballad x Remix x Drill x Rock - YouTube');

    // Part 1: Acoustic Ballad
    setSignal(ACOUSTIC_FIXTURES.acoustic_ballad);
    runTicks(classifier, 10);
    assert.equal(classifier.currentGenre, 'acoustic_ballad', 'Segment 1 should be acoustic_ballad');

    // Audio Dip #1 (soft fade-out -22dB for 0.75s)
    setSignal({ ...ACOUSTIC_FIXTURES.acoustic_ballad, volumeScale: 0.08 });
    runTicks(classifier, 3);

    // Part 2: EDM / Vinahouse Remix
    setSignal(ACOUSTIC_FIXTURES.edm_remix);
    runTicks(classifier, 10);
    assert.equal(classifier.currentGenre, 'edm_remix', 'Segment 2 after soft dip should re-detect edm_remix');

    // Audio Dip #2 (hard silence 0.75s)
    setSignal({ rms: 0.002, sub: 0, bass: 0, lowMid: 0, mid: 0, presence: 0, treble: 0 });
    runTicks(classifier, 3);

    // Part 3: Drill & 808 Trap
    setSignal(ACOUSTIC_FIXTURES.drill);
    runTicks(classifier, 10);
    assert.equal(classifier.currentGenre, 'drill', 'Segment 3 after short silence dip should re-detect drill');

    // Audio Dip #3 (soft volume dip)
    setSignal({ ...ACOUSTIC_FIXTURES.drill, volumeScale: 0.06 });
    runTicks(classifier, 3);

    // Part 4: Rock & Heavy Metal
    setSignal(ACOUSTIC_FIXTURES.rock_metal);
    runTicks(classifier, 10);
    assert.equal(classifier.currentGenre, 'rock_metal', 'Segment 4 after soft dip should re-detect rock_metal');

    assert.deepEqual(transitions, ['acoustic_ballad', 'edm_remix', 'drill', 'rock_metal']);
});

test('Stability: Brief 1-tick micro-pause (250ms) inside a single song does NOT trigger false unlock/re-detection', () => {
    const { analyser, audioCtx, setSignal, setSilence } = createMockAudioHarness();
    const transitions = [];
    const classifier = new AutoGenreClassifier(analyser, audioCtx, (res) => transitions.push(res.genre));
    classifier.enabled = true;
    classifier.setTabTitle('Central Cee - UK Drill Official MV');

    setSignal(ACOUSTIC_FIXTURES.drill);
    runTicks(classifier, 10);
    assert.equal(classifier.currentGenre, 'drill');
    assert.equal(classifier.isLocked, true);

    setSilence();
    runTicks(classifier, 1);
    assert.equal(classifier.isLocked, true, '1-tick micro-pause must NOT unlock track');

    setSignal(ACOUSTIC_FIXTURES.drill);
    runTicks(classifier, 6);
    assert.equal(classifier.currentGenre, 'drill');
    assert.equal(transitions.length, 1);
});

test('Metadata edge cases: Avoids false positive artist matches on normal titles', () => {
    const { analyser, audioCtx } = createMockAudioHarness();
    const classifier = new AutoGenreClassifier(analyser, audioCtx, () => {});

    const timerScores = classifier.scoreMetadata('10 min relaxing timer with nature rain sounds');
    assert.ok(!timerScores.kpop_vpop, 'Should not match "min" from K-Pop artist in "10 min"');

    const movieScores = classifier.scoreMetadata('Jack Sparrow Epic Orchestra Soundtrack');
    assert.ok(!movieScores.kpop_vpop, 'Should not match "jack" from V-Pop artist in "Jack Sparrow"');

    const mashupInfo = classifier.analyzeMetadata('Mashup Acoustic Ballad x Remix Nhẹ Nhàng');
    assert.equal(mashupInfo.isMultiGenreMix, true, 'Should detect mashup as multi-genre mix');
});

test('Dip recovery overrides stale single-track title when video contains multiple genres without "mashup" keyword', () => {
    const { analyser, audioCtx, setSignal } = createMockAudioHarness();
    const classifier = new AutoGenreClassifier(analyser, audioCtx, () => {});
    classifier.enabled = true;
    classifier.setTabTitle('Sơn Tùng M-TP - Chúng Ta Của Hiện Tại - YouTube');

    setSignal(ACOUSTIC_FIXTURES.kpop_vpop);
    runTicks(classifier, 8);
    assert.equal(classifier.currentGenre, 'kpop_vpop');

    setSignal({ ...ACOUSTIC_FIXTURES.kpop_vpop, volumeScale: 0.08 });
    runTicks(classifier, 3);

    setSignal(ACOUSTIC_FIXTURES.drill);
    runTicks(classifier, 8);
    assert.equal(classifier.currentGenre, 'drill', 'Post-dip audio should override stale single-track title');
});

test('Continuous mix without dip switches smoothly via fast EMA hysteresis', () => {
    const { analyser, audioCtx, setSignal } = createMockAudioHarness();
    const classifier = new AutoGenreClassifier(analyser, audioCtx, () => {});
    classifier.enabled = true;
    classifier.setTabTitle('Nonstop DJ Mix 2026 - YouTube');

    setSignal(ACOUSTIC_FIXTURES.acoustic_ballad);
    runTicks(classifier, 8);
    assert.equal(classifier.currentGenre, 'acoustic_ballad');

    setSignal(ACOUSTIC_FIXTURES.edm_remix);
    runTicks(classifier, 14);
    assert.equal(classifier.currentGenre, 'edm_remix', 'Continuous mix without dip should still switch via fast EMA');
});

test('Permanent volume slider reduction adapts sustainedRms instead of stalling in dip state', () => {
    const { analyser, audioCtx, setSignal } = createMockAudioHarness();
    const classifier = new AutoGenreClassifier(analyser, audioCtx, () => {});
    classifier.enabled = true;
    classifier.setTabTitle('Live Acoustic Session');

    setSignal(ACOUSTIC_FIXTURES.acoustic_ballad);
    runTicks(classifier, 8);
    assert.equal(classifier.currentGenre, 'acoustic_ballad');

    setSignal({ ...ACOUSTIC_FIXTURES.acoustic_ballad, volumeScale: 0.20 });
    runTicks(classifier, 16);
    assert.equal(classifier.inDip, false, 'Steady lower playback volume should adapt out of dip state');
    assert.equal(classifier.currentGenre, 'acoustic_ballad');
});

test('AI_GENRE_PROFILES effects isolation: switching genres cleanly resets residual effects', () => {
    const requiredKeys = ['spatial', 'reverb', 'bassEnhancer', 'limiter'];
    for (const [id, profile] of Object.entries(AI_GENRE_PROFILES)) {
        assert.ok(profile.effects, `${id} should define effects`);
        for (const k of requiredKeys) {
            assert.ok(
                Object.prototype.hasOwnProperty.call(profile.effects, k),
                `${id}.effects must explicitly define "${k}" so switching genres clears residual effects from previous genre`
            );
        }
    }
});

test('Single song stability: dynamic verse/chorus/bridge & 0.5s pause without metadata does NOT jump genres continuously', () => {
    const { analyser, audioCtx, setSignal } = createMockAudioHarness();
    const transitions = [];
    const classifier = new AutoGenreClassifier(analyser, audioCtx, (res) => transitions.push(res.genre));
    classifier.enabled = true;
    classifier.setTabTitle('Artist - Midnight Memories (Official Audio) - YouTube');

    // Verse (kpop_vpop vocal + beat)
    setSignal(ACOUSTIC_FIXTURES.kpop_vpop);
    runTicks(classifier, 12);
    assert.equal(classifier.currentGenre, 'kpop_vpop');

    // Dynamic quiet pre-chorus bridge (-11dB, 0.28x RMS) for 1.5s (6 ticks) -> normal dynamic range, NOT an inter-track dip
    setSignal({ ...ACOUSTIC_FIXTURES.acoustic_ballad, volumeScale: 0.28 });
    runTicks(classifier, 6);
    assert.equal(classifier.inDip, false, 'Normal -11dB quiet bridge must not falsely trigger soft dip');

    // 5s EDM-style drop / chorus (20 ticks)
    setSignal(ACOUSTIC_FIXTURES.edm_remix);
    runTicks(classifier, 20);
    assert.equal(classifier.currentGenre, 'kpop_vpop', '5s chorus variation in single song must not jump genre');

    // 0.5s (2-tick) dramatic silence pause before final chorus
    setSignal({ rms: 0.002, sub: 0, bass: 0, lowMid: 0, mid: 0, presence: 0, treble: 0 });
    runTicks(classifier, 2);

    // Final chorus with rock/guitar energy (20 ticks)
    setSignal(ACOUSTIC_FIXTURES.rock_metal);
    runTicks(classifier, 20);
    assert.equal(classifier.currentGenre, 'kpop_vpop', '0.5s pause + guitar chorus inside single song must remain stable');
    assert.deepEqual(transitions, ['kpop_vpop']);
});

test('Single song with metadata preserves genre after brief 0.75s dramatic pause when same song resumes', () => {
    const { analyser, audioCtx, setSignal, setSilence } = createMockAudioHarness();
    const transitions = [];
    const classifier = new AutoGenreClassifier(analyser, audioCtx, (res) => transitions.push(res.genre));
    classifier.enabled = true;
    classifier.setTabTitle('Sơn Tùng M-TP - Chúng Ta Của Hiện Tại - YouTube');

    setSignal(ACOUSTIC_FIXTURES.kpop_vpop);
    runTicks(classifier, 10);
    assert.equal(classifier.currentGenre, 'kpop_vpop');

    // 0.75s dramatic silence pause inside the same song
    setSilence();
    runTicks(classifier, 3);

    // Song resumes on a slightly bassier pop chorus
    setSignal({ ...ACOUSTIC_FIXTURES.kpop_vpop, bass: 0.20, mid: 0.24, presence: 0.16 });
    runTicks(classifier, 24);
    assert.equal(classifier.currentGenre, 'kpop_vpop');
    assert.equal(classifier.transitionedViaDip, false, 'Consistent post-pause audio should restore metadata protection');
    assert.deepEqual(transitions, ['kpop_vpop']);
});

test('Transient generic player titles and alternating mix challengers do not cause flapping', () => {
    const { analyser, audioCtx, setSignal } = createMockAudioHarness();
    const transitions = [];
    const classifier = new AutoGenreClassifier(analyser, audioCtx, (res) => transitions.push(res.genre));
    classifier.enabled = true;
    classifier.setTabTitle('Nonstop DJ Mix 2026 - YouTube');

    setSignal(ACOUSTIC_FIXTURES.acoustic_ballad);
    runTicks(classifier, 8);
    assert.equal(classifier.currentGenre, 'acoustic_ballad');

    // Transient player title while buffering/pausing must not unlock active track
    classifier.setTabTitle('Spotify – Web Player');
    assert.equal(classifier.isLocked, true);
    assert.equal(classifier.currentTabTitle, 'Nonstop DJ Mix 2026');

    // Alternating challengers (6 ticks drill, 6 ticks edm_remix, 6 ticks drill) must reset hysteresis on challenger change
    setSignal(ACOUSTIC_FIXTURES.drill);
    runTicks(classifier, 6);
    setSignal(ACOUSTIC_FIXTURES.edm_remix);
    runTicks(classifier, 6);
    setSignal(ACOUSTIC_FIXTURES.drill);
    runTicks(classifier, 6);
    assert.equal(classifier.currentGenre, 'acoustic_ballad', 'Alternating challengers must not combine hysteresis counts');
});
