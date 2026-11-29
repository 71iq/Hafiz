package app.hafizquran.zayt

import android.content.Context
import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Paint
import android.graphics.Rect
import android.graphics.RectF
import android.net.Uri
import android.os.SystemClock
import android.util.Log
import app.rive.Artboard
import app.rive.RenderBuffer
import app.rive.Result
import app.rive.RiveFile
import app.rive.RiveFileSource
import app.rive.StateMachine
import app.rive.ViewModelInstance
import app.rive.ViewModelSource
import app.rive.core.RiveWorker
import expo.modules.kotlin.AppContext
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import expo.modules.kotlin.records.Field
import expo.modules.kotlin.records.Record
import expo.modules.kotlin.viewevent.EventDispatcher
import expo.modules.kotlin.views.ExpoView
import kotlin.time.Duration.Companion.milliseconds
import kotlinx.coroutines.*

class Performance : Record {
    @Field var uri: String = ""
    @Field var timeline: String = "Zayt"
    @Field var token: String = ""
    @Field var duration: Int = 0
    @Field var rasterHeight: Int = 280
    @Field var tint: Int = 0
    @Field var fps: Int = 24
    @Field var idle: Boolean = false
}

class ZaytModule : Module() {
    override fun definition() = ModuleDefinition {
        Name("HafizZayt")
        View(ZaytView::class) {
            Events("onPaint", "onEnd", "onFailure")
            Prop("scene") { view: ZaytView, scene: Performance -> view.scene = scene }
            Prop("playing") { view: ZaytView, playing: Boolean -> view.playing = playing }
            OnViewDidUpdateProps { view: ZaytView -> view.update() }
            OnViewDestroys { view: ZaytView -> view.stop() }
        }
    }
}

class ZaytView(context: Context, appContext: AppContext) : ExpoView(context, appContext) {
    val onPaint by EventDispatcher()
    val onEnd by EventDispatcher()
    val onFailure by EventDispatcher()
    var scene: Performance? = null
    @Volatile var playing = false
    private var job: Job? = null
    private var generation = 0
    private var current = ""
    private var position = 0L
    private var bitmap: Bitmap? = null
    private val bounds = Rect()

    init {
        setWillNotDraw(false)
    }

    override fun onDraw(canvas: Canvas) {
        super.onDraw(canvas)
        bitmap?.let { canvas.drawBitmap(it, null, bounds, null) }
    }

    override fun onSizeChanged(w: Int, h: Int, oldW: Int, oldH: Int) {
        super.onSizeChanged(w, h, oldW, oldH)
        bounds.set(0, 0, w, h)
        update()
    }

    override fun onAttachedToWindow() {
        super.onAttachedToWindow()
        update()
    }

    override fun onDetachedFromWindow() {
        stop()
        super.onDetachedFromWindow()
    }

    fun stop() {
        generation++
        job?.cancel()
        job = null
        current = ""
    }

    fun update() {
        val request = scene ?: return
        val w = width
        val h = height
        if (!isAttachedToWindow || w <= 0 || h <= 0) return
        val key = "${request.token}/${request.uri}/${request.tint}/${w}x${h}"
        if (key == current) return
        val offset = if (current.substringBefore('/') == request.token) position else 0L
        stop()
        current = key
        val version = generation
        job =
            CoroutineScope(Dispatchers.Default).launch {
                try {
                    render(request, w, h, offset, version)
                } catch (e: CancellationException) {
                    throw e
                } catch (e: Exception) {
                    Log.w("HafizZayt", "Could not render local performance", e)
                    withContext(Dispatchers.Main) {
                        if (generation == version) onFailure(mapOf("token" to request.token))
                    }
                }
            }
    }

    private suspend fun render(scene: Performance, w: Int, h: Int, offset: Long, version: Int) =
        coroutineScope {
            // The view only blits a completed bitmap. EGL, decoding, state advancement, readback
            // and disposal never acquire the legacy renderer's frameLock on the UI thread.
            val bytes =
                context.contentResolver.openInputStream(Uri.parse(scene.uri))!!.use {
                    it.readBytes()
                }
            val worker = RiveWorker()
            try {
                val poll =
                    launch(Dispatchers.Main.immediate) {
                        while (isActive) {
                            worker.pollMessages()
                            delay(8)
                        }
                    }
                val loaded =
                    try {
                        RiveFile.fromSource(RiveFileSource.Bytes(bytes), worker)
                    } finally {
                        withContext(NonCancellable) { poll.cancelAndJoin() }
                    }
                val file =
                    when (loaded) {
                        is Result.Success -> loaded.value
                        is Result.Error -> throw loaded.throwable
                        else -> error("File is still loading")
                    }
                file.use {
                    Artboard.fromFile(file).use { board ->
                        StateMachine.fromArtboard(board, scene.timeline).use { machine ->
                            val binding =
                                if (scene.tint != 0)
                                    ViewModelInstance.fromFile(
                                        file,
                                        ViewModelSource.DefaultForArtboard(board).defaultInstance(),
                                    )
                                else null
                            binding?.let {
                                worker.bindViewModelInstance(
                                    machine.stateMachineHandle,
                                    it.instanceHandle,
                                )
                                it.setColor("color", scene.tint)
                            }
                            try {
                                playFrames(board, machine, worker, scene, w, h, offset, version)
                            } finally {
                                binding?.close()
                            }
                        }
                    }
                }
            } finally {
                worker.release("HafizZayt", "View changed")
            }
        }

    private suspend fun playFrames(
        board: Artboard,
        machine: StateMachine,
        worker: RiveWorker,
        scene: Performance,
        w: Int,
        h: Int,
        offset: Long,
        version: Int,
    ) = coroutineScope {
        // Rive's minification filter softens small eyes and leaves. Rasterize at the studio
        // resolution, then use Android's filtered bitmap draw just as the poster ImageView does.
        val sourceHeight = scene.rasterHeight
        val sourceWidth = sourceHeight * 4 / 5
        val scale = minOf(w.toFloat() / sourceWidth, h.toFloat() / sourceHeight)
        val dx = (w - sourceWidth * scale) / 2
        val dy = (h - sourceHeight * scale) / 2
        val destination = RectF(dx, dy, w - dx, h - dy)
        val filter = Paint(Paint.FILTER_BITMAP_FLAG)
        val buffer = RenderBuffer(sourceWidth, sourceHeight, worker)
        try {
            var time = offset
            var previous = 0L
            var start = 0L
            var first = true
            val frameCount = (scene.duration * scene.fps / 1000).coerceAtLeast(1)
            // A small Home loop fits in 3 MiB even on a high-density phone.
            // Once warm,
            // it only swaps immutable bitmaps. Larger canvases render on
            // demand.
            val cached =
                if (scene.idle && w.toLong() * h * 4 * frameCount <= 3 * 1024 * 1024)
                    arrayOfNulls<Bitmap>(frameCount)
                else null
            while (isActive) {
                val index = ((time * scene.fps / 1000) % frameCount).toInt()
                val frame =
                    cached?.get(index)
                        ?: run {
                            machine.advance((time - previous).milliseconds)
                            previous = time
                            val full = buffer.snapshot(board, machine).toBitmap()
                            val scaled = Bitmap.createBitmap(w, h, Bitmap.Config.ARGB_8888)
                            Canvas(scaled).drawBitmap(full, null, destination, filter)
                            full.recycle()
                            cached?.set(index, scaled)
                            scaled
                        }
                withContext(Dispatchers.Main) {
                    if (generation != version) throw CancellationException()
                    bitmap = frame
                    position = time
                    invalidate()
                    if (first) onPaint(mapOf("token" to scene.token))
                }
                if (first) {
                    // Keep the exact poster frame queued until React commits
                    // the opaque swap.
                    while (!playing) delay(16)
                    first = false
                    start = SystemClock.uptimeMillis() - time
                }
                if (time >= scene.duration) {
                    if (!scene.idle) {
                        withContext(Dispatchers.Main) {
                            if (generation == version) onEnd(mapOf("token" to scene.token))
                        }
                        break
                    }
                    delay(2200)
                    if (previous < scene.duration)
                        machine.advance((scene.duration - previous).milliseconds)
                    previous = 0
                    time = 0
                    start = SystemClock.uptimeMillis()
                }
                val next = ((time * scene.fps / 1000 + 1) * 1000 + scene.fps - 1) / scene.fps
                delay((start + next - SystemClock.uptimeMillis()).coerceAtLeast(1))
                time = (SystemClock.uptimeMillis() - start).coerceAtMost(scene.duration.toLong())
            }
        } finally {
            buffer.close()
        }
    }
}
