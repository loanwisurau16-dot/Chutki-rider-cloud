package com.example

import com.example.scanner.OrderQrParser
import com.example.scanner.QrResolveResult
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class OrderQrParserTest {

    @Test
    fun `pickup QR resolves JSON payload with matching orderId and pickupOtp`() {
        val raw = """{"orderId":"-O998877","pickupOtp":"4829","type":"PICKUP"}"""
        val res = OrderQrParser.resolveForPickup(raw, expectedOrderId = "-O998877", fallbackDisplayPickupCode = null)
        assertTrue(res is QrResolveResult.Success)
        assertEquals("4829", (res as QrResolveResult.Success).code)
    }

    @Test
    fun `pickup QR blocks mismatched orderId`() {
        val raw = """{"orderId":"-O111111","pickupOtp":"4829"}"""
        val res = OrderQrParser.resolveForPickup(raw, expectedOrderId = "-O998877", fallbackDisplayPickupCode = "4829")
        assertTrue(res is QrResolveResult.Error)
        assertTrue((res as QrResolveResult.Error).message.contains("Wrong Order QR"))
    }

    @Test
    fun `pickup QR supports orderId-only QR with displayable fallback code`() {
        val res = OrderQrParser.resolveForPickup("-O998877", expectedOrderId = "-O998877", fallbackDisplayPickupCode = "5192")
        assertTrue(res is QrResolveResult.Success)
        assertEquals("5192", (res as QrResolveResult.Success).code)
    }

    @Test
    fun `delivery QR resolves URL deep link and delimited payloads`() {
        val urlRes = OrderQrParser.resolveForDelivery(
            rawValue = "chutki://deliver?orderId=-O554433&pin=7391",
            expectedOrderIds = listOf("-O554433"),
            tripId = "-O554433"
        )
        assertTrue(urlRes is QrResolveResult.Success)
        assertEquals("7391", (urlRes as QrResolveResult.Success).code)

        val kvRes = OrderQrParser.resolveForDelivery(
            rawValue = "ORDER:554433|PIN:6042",
            expectedOrderIds = listOf("-O554433"),
            tripId = "-O554433"
        )
        assertTrue(kvRes is QrResolveResult.Success)
        assertEquals("6042", (kvRes as QrResolveResult.Success).code)
    }

    @Test
    fun `delivery QR resolves plain 4-digit PIN and rejects pickup-typed QR`() {
        val plainRes = OrderQrParser.resolveForDelivery(
            rawValue = "8841",
            expectedOrderIds = listOf("-O554433"),
            tripId = "-O554433"
        )
        assertTrue(plainRes is QrResolveResult.Success)
        assertEquals("8841", (plainRes as QrResolveResult.Success).code)

        val wrongStage = OrderQrParser.resolveForDelivery(
            rawValue = """{"orderId":"-O554433","otp":"8841","type":"PICKUP"}""",
            expectedOrderIds = listOf("-O554433"),
            tripId = "-O554433"
        )
        assertTrue(wrongStage is QrResolveResult.Error)
    }
}
