package com.anonymous.hafiz.widget

import android.content.Context
import android.media.AudioAttributes
import android.media.AudioManager
import android.media.SoundPool
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.util.Log
import com.anonymous.hafiz.R
import com.facebook.react.bridge.LifecycleEventListener
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.common.LifecycleState

/** Short reward effects. No audio focus or process-wide audio mode is requested. */
internal class ZaytSounds(private val context: ReactApplicationContext) : LifecycleEventListener {
  private val main = Handler(Looper.getMainLooper())
  private val audio = context.getSystemService(Context.AUDIO_SERVICE) as AudioManager
  private val samples = mutableMapOf<String, Int>()
  private val ready = mutableSetOf<Int>()
  private var pool: SoundPool? = null
  private var pending: Request? = null
  private var activeId: String? = null
  private var stream = 0
  private val guard = object : Runnable {
    override fun run() {
      if (stream == 0) return
      if (allowed()) main.postDelayed(this, 80) else stop()
    }
  }
  private data class Request(val id: String, val kind: String, val deadline: Long, val promise: Promise)

  fun ringerMode(): Int = audio.ringerMode
  fun musicActive(): Boolean = audio.isMusicActive
  private fun allowed() =
    context.lifecycleState == LifecycleState.RESUMED && context.currentActivity?.hasWindowFocus() == true &&
      ringerMode() == AudioManager.RINGER_MODE_NORMAL && !musicActive() && audio.mode == AudioManager.MODE_NORMAL

  private fun player(): SoundPool {
    pool?.let { return it }
    val attributes = AudioAttributes.Builder()
      .setUsage(AudioAttributes.USAGE_ASSISTANCE_SONIFICATION)
      .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
      .build()
    val next = SoundPool.Builder().setMaxStreams(1).setAudioAttributes(attributes).build()
    pool = next
    next.setOnLoadCompleteListener { source, sample, status ->
      if (pool !== source) return@setOnLoadCompleteListener
      if (status != 0) {
        stop()
        release()
        return@setOnLoadCompleteListener
      }
      ready.add(sample)
      if (pending?.let { samples[it.kind] } == sample) startPending()
    }
    samples["drop"] = next.load(context, R.raw.zayt_drop, 1)
    samples["glint"] = next.load(context, R.raw.zayt_glint, 1)
    return next
  }

  fun play(id: String, kind: String, promise: Promise) {
    main.post {
      if ((kind != "drop" && kind != "glint") || !allowed()) {
        promise.resolve(false)
        return@post
      }
      stop()
      try {
        player()
        val request = Request(id, kind, SystemClock.uptimeMillis() + 1200, promise)
        pending = request
        if (samples[kind] in ready) startPending()
        else main.postAtTime({ if (pending === request) stop() }, request.deadline)
      } catch (error: RuntimeException) {
        pending = null
        release()
        promise.resolve(false)
      }
    }
  }

  private fun startPending() {
    val request = pending ?: return
    pending = null
    val sample = samples[request.kind]
    if (sample == null || !allowed() || SystemClock.uptimeMillis() > request.deadline) {
      request.promise.resolve(false)
      return
    }
    stream = pool?.play(sample, 1f, 1f, 1, 0, 1f) ?: 0
    activeId = request.id
    request.promise.resolve(stream != 0)
    if (stream != 0) {
      Log.d("HafizZaytSound", "Played ${request.kind}")
      main.postDelayed(guard, 80)
      main.postDelayed({ if (activeId == request.id) stop() }, 750)
    }
  }

  fun cancel(id: String) { main.post { if (pending?.id == id || activeId == id) stop() } }

  private fun stop() {
    pending?.promise?.resolve(false)
    pending = null
    if (stream != 0) pool?.stop(stream)
    stream = 0
    activeId = null
    main.removeCallbacks(guard)
  }
  private fun release() {
    pool?.release()
    pool = null
    samples.clear()
    ready.clear()
  }
  override fun onHostResume() {}
  override fun onHostPause() { main.post { stop() } }
  override fun onHostDestroy() { dispose() }
  fun dispose() { main.post { stop(); release() } }
}
