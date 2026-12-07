package main

import (
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/x509"
	"testing"
	"time"
)

func TestGeneratedCertificate(t *testing.T) {
	a, err := certificate(settings{})
	if err != nil {
		t.Fatal(err)
	}
	b, err := certificate(settings{})
	if err != nil {
		t.Fatal(err)
	}
	leaf, err := x509.ParseCertificate(a.Certificate[0])
	if err != nil {
		t.Fatal(err)
	}
	key, ok := leaf.PublicKey.(*ecdsa.PublicKey)
	if !ok || key.Curve != elliptic.P256() || leaf.VerifyHostname("127.0.0.1") != nil || leaf.NotAfter.Sub(leaf.NotBefore) > 14*24*time.Hour {
		t.Fatal("certificate does not meet browser pinning requirements")
	}
	if string(a.Certificate[0]) == string(b.Certificate[0]) {
		t.Fatal("certificate reused")
	}
}
func TestMissingSuppliedKey(t *testing.T) {
	if _, err := certificate(settings{CertPath: "missing.pem"}); err == nil {
		t.Fatal("missing supplied certificate was accepted")
	}
}
