package com.example.ui.components

import android.Manifest
import android.content.pm.PackageManager
import android.util.Log
import androidx.activity.compose.BackHandler
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.PickVisualMediaRequest
import androidx.activity.result.contract.ActivityResultContracts
import androidx.annotation.OptIn
import androidx.camera.core.Camera
import androidx.camera.core.CameraSelector
import androidx.camera.core.ExperimentalGetImage
import androidx.camera.core.ImageAnalysis
import androidx.camera.core.Preview
import androidx.camera.lifecycle.ProcessCameraProvider
import androidx.camera.view.PreviewView
import androidx.compose.animation.core.LinearEasing
import androidx.compose.animation.core.RepeatMode
import androidx.compose.animation.core.animateFloat
import androidx.compose.animation.core.infiniteRepeatable
import androidx.compose.animation.core.rememberInfiniteTransition
import androidx.compose.animation.core.tween
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawing
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.CameraAlt
import androidx.compose.material.icons.filled.Close
import androidx.compose.material.icons.filled.FlashOff
import androidx.compose.material.icons.filled.FlashOn
import androidx.compose.material.icons.filled.Keyboard
import androidx.compose.material.icons.filled.PhotoLibrary
import androidx.compose.material.icons.filled.QrCodeScanner
import androidx.compose.material.icons.filled.WarningAmber
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.BlendMode
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.CompositingStrategy
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.compose.ui.viewinterop.AndroidView
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import androidx.core.content.ContextCompat
import androidx.lifecycle.compose.LocalLifecycleOwner
import com.example.R
import com.example.ui.theme.CrimsonDanger
import com.example.ui.theme.CrimsonLight
import com.example.ui.theme.EmeraldBright
import com.example.ui.theme.EmeraldPrimary
import com.example.ui.theme.SkyInfo
import com.example.ui.theme.TerminalBorder
import com.example.ui.theme.TerminalSurface
import com.example.ui.theme.TextMuted
import com.example.ui.theme.TextPrimary
import com.google.mlkit.vision.barcode.BarcodeScannerOptions
import com.google.mlkit.vision.barcode.BarcodeScanning
import com.google.mlkit.vision.barcode.common.Barcode
import com.google.mlkit.vision.common.InputImage
import kotlinx.coroutines.delay
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicBoolean

enum class OrderQrScanMode {
    PICKUP,
    DELIVERY,
    QUICK
}

/**
 * Full-screen live CameraX + ML Kit Order QR & Barcode scanner dialog.
 * Supports live camera scanning, flashlight toggle, gallery QR decoding fallback,
 * inline wrong-QR error feedback with auto-resume, and manual OTP fallback.
 *
 * [onQrScanned] returns `null` when the scanned QR is accepted (dialog closes),
 * or returns a non-null error message to display inline while keeping the scanner open.
 */
@Composable
fun OrderQrScannerDialog(
    mode: OrderQrScanMode,
    subtitle: String,
    onDismiss: () -> Unit,
    onQrScanned: (rawValue: String) -> String?
) {
    val context = LocalContext.current
    val haptic = LocalHapticFeedback.current
    val currentOnQrScanned by rememberUpdatedState(onQrScanned)

    var hasCameraPermission by remember {
        mutableStateOf(
            ContextCompat.checkSelfPermission(context, Manifest.permission.CAMERA) == PackageManager.PERMISSION_GRANTED
        )
    }
    var permissionRequestedOnce by remember { mutableStateOf(false) }
    var torchEnabled by remember { mutableStateOf(false) }
    var cameraAvailable by remember { mutableStateOf(true) }
    var boundCamera by remember { mutableStateOf<Camera?>(null) }
    var inlineError by remember { mutableStateOf<String?>(null) }
    val scanCooldown = remember { AtomicBoolean(false) }

    val cameraPermissionLauncher = rememberLauncherForActivityResult(
        contract = ActivityResultContracts.RequestPermission()
    ) { granted ->
        hasCameraPermission = granted
        permissionRequestedOnce = true
    }

    LaunchedEffect(Unit) {
        if (!hasCameraPermission && !permissionRequestedOnce) {
            permissionRequestedOnce = true
            cameraPermissionLauncher.launch(Manifest.permission.CAMERA)
        }
    }

    // Auto-clear inline scan errors and unlock scanner after 1.6s so rider can rescan
    LaunchedEffect(inlineError) {
        if (inlineError != null) {
            delay(1800L)
            scanCooldown.set(false)
            delay(1400L)
            inlineError = null
        }
    }

    fun handleDetectedValue(rawValue: String) {
        if (rawValue.isBlank()) return
        if (!scanCooldown.compareAndSet(false, true)) return
        haptic.performHapticFeedback(HapticFeedbackType.LongPress)
        val error = currentOnQrScanned(rawValue)
        if (error == null) {
            onDismiss()
        } else {
            inlineError = error
        }
    }

    val galleryScannerLauncher = rememberLauncherForActivityResult(
        contract = ActivityResultContracts.PickVisualMedia()
    ) { uri ->
        if (uri != null) {
            runCatching {
                val inputImage = InputImage.fromFilePath(context, uri)
                val options = BarcodeScannerOptions.Builder()
                    .setBarcodeFormats(
                        Barcode.FORMAT_QR_CODE,
                        Barcode.FORMAT_CODE_128,
                        Barcode.FORMAT_CODE_39,
                        Barcode.FORMAT_EAN_13
                    )
                    .build()
                val galleryScanner = BarcodeScanning.getClient(options)
                galleryScanner.process(inputImage)
                    .addOnSuccessListener { barcodes ->
                        val raw = barcodes.firstNotNullOfOrNull { it.rawValue?.takeIf { v -> v.isNotBlank() } }
                        if (raw != null) {
                            scanCooldown.set(false)
                            handleDetectedValue(raw)
                        } else {
                            inlineError = "No Order QR code found in the selected photo."
                        }
                    }
                    .addOnFailureListener {
                        inlineError = "Could not read QR code from photo. Try live scanner."
                    }
                    .addOnCompleteListener {
                        runCatching { galleryScanner.close() }
                    }
            }.onFailure {
                inlineError = "Unable to open selected image for QR scan."
            }
        }
    }

    val accentColor = when (mode) {
        OrderQrScanMode.PICKUP -> SkyInfo
        OrderQrScanMode.DELIVERY -> EmeraldPrimary
        OrderQrScanMode.QUICK -> EmeraldBright
    }

    val titleText = when (mode) {
        OrderQrScanMode.PICKUP -> stringResource(R.string.qr_scanner_title_pickup)
        OrderQrScanMode.DELIVERY -> stringResource(R.string.qr_scanner_title_delivery)
        OrderQrScanMode.QUICK -> stringResource(R.string.qr_scanner_title_quick)
    }

    val hintText = when (mode) {
        OrderQrScanMode.PICKUP -> stringResource(R.string.qr_scanner_hint_pickup)
        OrderQrScanMode.DELIVERY -> stringResource(R.string.qr_scanner_hint_delivery)
        OrderQrScanMode.QUICK -> stringResource(R.string.qr_scanner_hint_quick)
    }

    BackHandler { onDismiss() }

    Dialog(
        onDismissRequest = onDismiss,
        properties = DialogProperties(
            usePlatformDefaultWidth = false,
            decorFitsSystemWindows = false
        )
    ) {
        Box(
            modifier = Modifier
                .fillMaxSize()
                .background(Color(0xFF04070E))
                .testTag("order_qr_scanner_dialog")
        ) {
            if (hasCameraPermission && cameraAvailable) {
                LiveCameraQrPreview(
                    torchEnabled = torchEnabled,
                    onCameraBound = { boundCamera = it },
                    onCameraUnavailable = { cameraAvailable = false },
                    onBarcodeDetected = { raw -> handleDetectedValue(raw) }
                )

                // Dark scrim + glowing viewfinder cutout + animated laser sweep
                QrViewfinderOverlay(accentColor = accentColor)
            } else {
                // Permission denied or device camera unavailable fallback
                Column(
                    modifier = Modifier
                        .fillMaxSize()
                        .windowInsetsPadding(WindowInsets.safeDrawing)
                        .padding(horizontal = 28.dp),
                    verticalArrangement = Arrangement.Center,
                    horizontalAlignment = Alignment.CenterHorizontally
                ) {
                    Box(
                        modifier = Modifier
                            .size(72.dp)
                            .clip(CircleShape)
                            .background(accentColor.copy(alpha = 0.16f))
                            .border(1.5.dp, accentColor, CircleShape),
                        contentAlignment = Alignment.Center
                    ) {
                        Icon(
                            imageVector = Icons.Default.CameraAlt,
                            contentDescription = null,
                            tint = accentColor,
                            modifier = Modifier.size(34.dp)
                        )
                    }
                    Spacer(Modifier.height(16.dp))
                    Text(
                        text = if (!cameraAvailable) "Camera Unavailable" else stringResource(R.string.qr_scanner_permission_title),
                        style = MaterialTheme.typography.titleLarge,
                        color = TextPrimary,
                        textAlign = TextAlign.Center
                    )
                    Spacer(Modifier.height(8.dp))
                    Text(
                        text = if (!cameraAvailable) {
                            "Could not start live camera preview on this device. You can scan an Order QR from Gallery or enter the 4-digit code manually."
                        } else {
                            stringResource(R.string.qr_scanner_permission_body)
                        },
                        style = MaterialTheme.typography.bodyMedium,
                        color = TextMuted,
                        textAlign = TextAlign.Center
                    )
                    Spacer(Modifier.height(20.dp))
                    if (!hasCameraPermission) {
                        Button(
                            onClick = { cameraPermissionLauncher.launch(Manifest.permission.CAMERA) },
                            colors = ButtonDefaults.buttonColors(containerColor = accentColor, contentColor = Color.Black),
                            shape = RoundedCornerShape(14.dp),
                            modifier = Modifier
                                .fillMaxWidth()
                                .height(48.dp)
                                .testTag("qr_grant_camera_permission_button")
                        ) {
                            Icon(Icons.Default.QrCodeScanner, contentDescription = null, modifier = Modifier.size(18.dp))
                            Spacer(Modifier.width(8.dp))
                            Text(stringResource(R.string.qr_scanner_grant_permission), fontWeight = FontWeight.Bold)
                        }
                    }
                }
            }

            // Top bar with Close, Title Badge, and Flashlight Toggle
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .align(Alignment.TopCenter)
                    .statusBarsPadding()
                    .padding(horizontal = 16.dp, vertical = 14.dp),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically
            ) {
                IconButton(
                    onClick = onDismiss,
                    modifier = Modifier
                        .size(48.dp)
                        .clip(CircleShape)
                        .background(Color.Black.copy(alpha = 0.58f))
                        .border(1.dp, Color.White.copy(alpha = 0.2f), CircleShape)
                        .testTag("qr_scanner_close_button")
                ) {
                    Icon(
                        imageVector = Icons.Default.Close,
                        contentDescription = stringResource(R.string.cd_qr_close),
                        tint = Color.White
                    )
                }

                Column(
                    horizontalAlignment = Alignment.CenterHorizontally,
                    modifier = Modifier
                        .weight(1f)
                        .padding(horizontal = 10.dp)
                ) {
                    Surface(
                        color = Color.Black.copy(alpha = 0.62f),
                        shape = RoundedCornerShape(20.dp),
                        border = BorderStroke(1.dp, accentColor.copy(alpha = 0.7f))
                    ) {
                        Row(
                            modifier = Modifier.padding(horizontal = 12.dp, vertical = 6.dp),
                            verticalAlignment = Alignment.CenterVertically
                        ) {
                            Icon(
                                imageVector = Icons.Default.QrCodeScanner,
                                contentDescription = null,
                                tint = accentColor,
                                modifier = Modifier.size(16.dp)
                            )
                            Spacer(Modifier.width(6.dp))
                            Text(
                                text = titleText,
                                style = MaterialTheme.typography.labelLarge,
                                color = Color.White,
                                fontWeight = FontWeight.Bold
                            )
                        }
                    }
                    if (subtitle.isNotBlank()) {
                        Spacer(Modifier.height(4.dp))
                        Text(
                            text = subtitle,
                            style = MaterialTheme.typography.labelSmall,
                            color = Color.White.copy(alpha = 0.85f),
                            textAlign = TextAlign.Center
                        )
                    }
                }

                val hasFlash = boundCamera?.cameraInfo?.hasFlashUnit() == true
                IconButton(
                    onClick = {
                        if (hasFlash) {
                            torchEnabled = !torchEnabled
                            runCatching { boundCamera?.cameraControl?.enableTorch(torchEnabled) }
                        }
                    },
                    enabled = hasCameraPermission && cameraAvailable && hasFlash,
                    modifier = Modifier
                        .size(48.dp)
                        .clip(CircleShape)
                        .background(
                            if (torchEnabled) accentColor.copy(alpha = 0.9f)
                            else Color.Black.copy(alpha = 0.58f)
                        )
                        .border(
                            1.dp,
                            if (torchEnabled) accentColor else Color.White.copy(alpha = 0.2f),
                            CircleShape
                        )
                        .testTag("qr_scanner_torch_button")
                ) {
                    Icon(
                        imageVector = if (torchEnabled) Icons.Default.FlashOn else Icons.Default.FlashOff,
                        contentDescription = stringResource(R.string.cd_qr_torch),
                        tint = if (torchEnabled) Color.Black else Color.White
                    )
                }
            }

            // Bottom floating status & fallback actions sheet
            Surface(
                color = TerminalSurface.copy(alpha = 0.95f),
                shape = RoundedCornerShape(topStart = 24.dp, topEnd = 24.dp),
                border = BorderStroke(1.dp, TerminalBorder),
                modifier = Modifier
                    .fillMaxWidth()
                    .align(Alignment.BottomCenter)
            ) {
                Column(
                    modifier = Modifier
                        .fillMaxWidth()
                        .navigationBarsPadding()
                        .padding(horizontal = 20.dp, vertical = 18.dp),
                    horizontalAlignment = Alignment.CenterHorizontally
                ) {
                    if (inlineError != null) {
                        Row(
                            modifier = Modifier
                                .fillMaxWidth()
                                .clip(RoundedCornerShape(12.dp))
                                .background(CrimsonDanger.copy(alpha = 0.18f))
                                .border(1.dp, CrimsonDanger, RoundedCornerShape(12.dp))
                                .padding(horizontal = 12.dp, vertical = 10.dp)
                                .testTag("qr_scanner_error_banner"),
                            verticalAlignment = Alignment.CenterVertically
                        ) {
                            Icon(
                                imageVector = Icons.Default.WarningAmber,
                                contentDescription = null,
                                tint = CrimsonLight,
                                modifier = Modifier.size(18.dp)
                            )
                            Spacer(Modifier.width(8.dp))
                            Text(
                                text = inlineError.orEmpty(),
                                style = MaterialTheme.typography.bodySmall,
                                color = CrimsonLight,
                                fontWeight = FontWeight.SemiBold
                            )
                        }
                        Spacer(Modifier.height(12.dp))
                    }

                    Text(
                        text = hintText,
                        style = MaterialTheme.typography.bodySmall,
                        color = TextMuted,
                        textAlign = TextAlign.Center
                    )
                    Spacer(Modifier.height(14.dp))
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.spacedBy(10.dp)
                    ) {
                        OutlinedButton(
                            onClick = {
                                galleryScannerLauncher.launch(
                                    PickVisualMediaRequest(ActivityResultContracts.PickVisualMedia.ImageOnly)
                                )
                            },
                            border = BorderStroke(1.dp, accentColor.copy(alpha = 0.7f)),
                            shape = RoundedCornerShape(14.dp),
                            modifier = Modifier
                                .weight(1f)
                                .height(48.dp)
                                .testTag("qr_scan_from_gallery_button")
                        ) {
                            Icon(
                                imageVector = Icons.Default.PhotoLibrary,
                                contentDescription = null,
                                tint = accentColor,
                                modifier = Modifier.size(16.dp)
                            )
                            Spacer(Modifier.width(6.dp))
                            Text(
                                text = stringResource(R.string.qr_scanner_from_gallery),
                                color = accentColor,
                                style = MaterialTheme.typography.labelMedium
                            )
                        }
                        OutlinedButton(
                            onClick = onDismiss,
                            border = BorderStroke(1.dp, TerminalBorder),
                            shape = RoundedCornerShape(14.dp),
                            modifier = Modifier
                                .weight(1f)
                                .height(48.dp)
                                .testTag("qr_manual_entry_button")
                        ) {
                            Icon(
                                imageVector = Icons.Default.Keyboard,
                                contentDescription = null,
                                tint = TextPrimary,
                                modifier = Modifier.size(16.dp)
                            )
                            Spacer(Modifier.width(6.dp))
                            Text(
                                text = stringResource(R.string.qr_scanner_manual_entry),
                                color = TextPrimary,
                                style = MaterialTheme.typography.labelMedium
                            )
                        }
                    }
                }
            }
        }
    }
}

@OptIn(ExperimentalGetImage::class)
@Composable
private fun LiveCameraQrPreview(
    torchEnabled: Boolean,
    onCameraBound: (Camera?) -> Unit,
    onCameraUnavailable: () -> Unit,
    onBarcodeDetected: (String) -> Unit
) {
    val context = LocalContext.current
    val lifecycleOwner = LocalLifecycleOwner.current
    val currentOnBarcodeDetected by rememberUpdatedState(onBarcodeDetected)
    val currentOnCameraBound by rememberUpdatedState(onCameraBound)
    val currentOnCameraUnavailable by rememberUpdatedState(onCameraUnavailable)

    val analysisExecutor = remember { Executors.newSingleThreadExecutor() }
    val barcodeScanner = remember {
        val options = BarcodeScannerOptions.Builder()
            .setBarcodeFormats(
                Barcode.FORMAT_QR_CODE,
                Barcode.FORMAT_CODE_128,
                Barcode.FORMAT_CODE_39,
                Barcode.FORMAT_EAN_13
            )
            .build()
        BarcodeScanning.getClient(options)
    }

    val previewView = remember {
        PreviewView(context).apply {
            scaleType = PreviewView.ScaleType.FILL_CENTER
            implementationMode = PreviewView.ImplementationMode.COMPATIBLE
        }
    }

    var cameraProviderRef by remember { mutableStateOf<ProcessCameraProvider?>(null) }

    DisposableEffect(lifecycleOwner) {
        val cameraProviderFuture = ProcessCameraProvider.getInstance(context)
        val mainExecutor = ContextCompat.getMainExecutor(context)

        cameraProviderFuture.addListener(
            {
                runCatching {
                    val cameraProvider = cameraProviderFuture.get()
                    cameraProviderRef = cameraProvider
                    val preview = Preview.Builder().build().also {
                        it.surfaceProvider = previewView.surfaceProvider
                    }
                    val imageAnalysis = ImageAnalysis.Builder()
                        .setBackpressureStrategy(ImageAnalysis.STRATEGY_KEEP_ONLY_LATEST)
                        .build()
                        .also { analysis ->
                            analysis.setAnalyzer(analysisExecutor) { imageProxy ->
                                val mediaImage = imageProxy.image
                                if (mediaImage != null) {
                                    val inputImage = InputImage.fromMediaImage(
                                        mediaImage,
                                        imageProxy.imageInfo.rotationDegrees
                                    )
                                    barcodeScanner.process(inputImage)
                                        .addOnSuccessListener { barcodes ->
                                            val raw = barcodes.firstNotNullOfOrNull {
                                                it.rawValue?.takeIf { value -> value.isNotBlank() }
                                            }
                                            if (raw != null) {
                                                mainExecutor.execute {
                                                    currentOnBarcodeDetected(raw)
                                                }
                                            }
                                        }
                                        .addOnCompleteListener {
                                            imageProxy.close()
                                        }
                                } else {
                                    imageProxy.close()
                                }
                            }
                        }

                    val selector = when {
                        cameraProvider.hasCamera(CameraSelector.DEFAULT_BACK_CAMERA) -> CameraSelector.DEFAULT_BACK_CAMERA
                        cameraProvider.hasCamera(CameraSelector.DEFAULT_FRONT_CAMERA) -> CameraSelector.DEFAULT_FRONT_CAMERA
                        else -> null
                    }
                    if (selector == null) {
                        currentOnCameraUnavailable()
                        return@runCatching
                    }

                    cameraProvider.unbindAll()
                    val camera = cameraProvider.bindToLifecycle(
                        lifecycleOwner,
                        selector,
                        preview,
                        imageAnalysis
                    )
                    if (camera.cameraInfo.hasFlashUnit()) {
                        camera.cameraControl.enableTorch(torchEnabled)
                    }
                    currentOnCameraBound(camera)
                }.onFailure { err ->
                    Log.e("OrderQrScanner", "Failed to start CameraX QR scanner", err)
                    currentOnCameraUnavailable()
                }
            },
            mainExecutor
        )

        onDispose {
            runCatching { cameraProviderRef?.unbindAll() }
            currentOnCameraBound(null)
            runCatching { barcodeScanner.close() }
            runCatching { analysisExecutor.shutdown() }
        }
    }

    AndroidView(
        factory = { previewView },
        modifier = Modifier.fillMaxSize()
    )
}

@Composable
private fun QrViewfinderOverlay(accentColor: Color) {
    val infiniteTransition = rememberInfiniteTransition(label = "qr_laser_transition")
    val laserProgress by infiniteTransition.animateFloat(
        initialValue = 0.06f,
        targetValue = 0.94f,
        animationSpec = infiniteRepeatable(
            animation = tween(durationMillis = 1900, easing = LinearEasing),
            repeatMode = RepeatMode.Reverse
        ),
        label = "qr_laser_progress"
    )

    Canvas(
        modifier = Modifier
            .fillMaxSize()
            .graphicsLayer { compositingStrategy = CompositingStrategy.Offscreen }
    ) {
        val boxSide = (minOf(size.width, size.height) * 0.66f).coerceIn(220.dp.toPx(), 290.dp.toPx())
        val left = (size.width - boxSide) / 2f
        val top = (size.height - boxSide) / 2f - 28.dp.toPx()
        val boxRect = Rect(left, top, left + boxSide, top + boxSide)
        val cornerRadiusPx = 22.dp.toPx()

        // Dimmed scrim outside the scan window
        drawRect(color = Color.Black.copy(alpha = 0.62f))

        // Clear rounded scan cutout
        drawRoundRect(
            color = Color.Transparent,
            topLeft = Offset(boxRect.left, boxRect.top),
            size = Size(boxRect.width, boxRect.height),
            cornerRadius = CornerRadius(cornerRadiusPx, cornerRadiusPx),
            blendMode = BlendMode.Clear
        )

        // Subtle inner frame border
        drawRoundRect(
            color = Color.White.copy(alpha = 0.25f),
            topLeft = Offset(boxRect.left, boxRect.top),
            size = Size(boxRect.width, boxRect.height),
            cornerRadius = CornerRadius(cornerRadiusPx, cornerRadiusPx),
            style = androidx.compose.ui.graphics.drawscope.Stroke(width = 1.2.dp.toPx())
        )

        // Glowing corner brackets
        val bracketLen = 30.dp.toPx()
        val strokeW = 4.dp.toPx()
        // Top-left
        drawLine(accentColor, Offset(boxRect.left, boxRect.top + bracketLen), Offset(boxRect.left, boxRect.top + 8f), strokeW, StrokeCap.Round)
        drawLine(accentColor, Offset(boxRect.left + 8f, boxRect.top), Offset(boxRect.left + bracketLen, boxRect.top), strokeW, StrokeCap.Round)
        // Top-right
        drawLine(accentColor, Offset(boxRect.right - bracketLen, boxRect.top), Offset(boxRect.right - 8f, boxRect.top), strokeW, StrokeCap.Round)
        drawLine(accentColor, Offset(boxRect.right, boxRect.top + 8f), Offset(boxRect.right, boxRect.top + bracketLen), strokeW, StrokeCap.Round)
        // Bottom-left
        drawLine(accentColor, Offset(boxRect.left, boxRect.bottom - bracketLen), Offset(boxRect.left, boxRect.bottom - 8f), strokeW, StrokeCap.Round)
        drawLine(accentColor, Offset(boxRect.left + 8f, boxRect.bottom), Offset(boxRect.left + bracketLen, boxRect.bottom), strokeW, StrokeCap.Round)
        // Bottom-right
        drawLine(accentColor, Offset(boxRect.right - bracketLen, boxRect.bottom), Offset(boxRect.right - 8f, boxRect.bottom), strokeW, StrokeCap.Round)
        drawLine(accentColor, Offset(boxRect.right, boxRect.bottom - 8f), Offset(boxRect.right, boxRect.bottom - bracketLen), strokeW, StrokeCap.Round)

        // Animated laser line sweeping smoothly inside scan frame
        val laserY = boxRect.top + boxRect.height * laserProgress
        drawRect(
            brush = Brush.horizontalGradient(
                colors = listOf(
                    Color.Transparent,
                    accentColor.copy(alpha = 0.95f),
                    Color.White,
                    accentColor.copy(alpha = 0.95f),
                    Color.Transparent
                ),
                startX = boxRect.left + 12.dp.toPx(),
                endX = boxRect.right - 12.dp.toPx()
            ),
            topLeft = Offset(boxRect.left + 12.dp.toPx(), laserY - 1.5.dp.toPx()),
            size = Size(boxRect.width - 24.dp.toPx(), 3.dp.toPx())
        )
    }
}
