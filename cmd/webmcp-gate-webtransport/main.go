package main

import (
	"bufio"
	"context"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/sha256"
	"crypto/tls"
	"crypto/x509"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"math/big"
	"net"
	"net/http"
	"os"
	"slices"
	"strconv"
	"time"

	"github.com/gorilla/websocket"
	"github.com/quic-go/quic-go/http3"
	wt "github.com/quic-go/webtransport-go"
)

type settings struct {
	Pipe, Secret, CertPath, KeyPath string
	Origins                         []string
	Port, PortRange                 int
}

func certificate(c settings) (tls.Certificate, error) {
	if c.CertPath != "" || c.KeyPath != "" {
		pair, err := tls.LoadX509KeyPair(c.CertPath, c.KeyPath)
		if err != nil {
			return tls.Certificate{}, errors.New("cannot load supplied certificate and matching key")
		}
		leaf, err := x509.ParseCertificate(pair.Certificate[0])
		if err != nil {
			return tls.Certificate{}, err
		}
		key, ok := leaf.PublicKey.(*ecdsa.PublicKey)
		now := time.Now()
		if !ok || key.Curve != elliptic.P256() || now.Before(leaf.NotBefore) || !now.Before(leaf.NotAfter) || leaf.NotAfter.Sub(leaf.NotBefore) > 14*24*time.Hour {
			return tls.Certificate{}, errors.New("pinned certificate must be a currently valid ECDSA P-256 certificate with lifetime at most 14 days")
		}
		return pair, nil
	}
	key, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		return tls.Certificate{}, err
	}
	serial, err := rand.Int(rand.Reader, new(big.Int).Lsh(big.NewInt(1), 128))
	if err != nil {
		return tls.Certificate{}, err
	}
	now := time.Now()
	leaf := &x509.Certificate{SerialNumber: serial, NotBefore: now.Add(-time.Minute), NotAfter: now.Add(7 * 24 * time.Hour), IPAddresses: []net.IP{net.IPv4(127, 0, 0, 1)}, KeyUsage: x509.KeyUsageDigitalSignature, ExtKeyUsage: []x509.ExtKeyUsage{x509.ExtKeyUsageServerAuth}}
	der, err := x509.CreateCertificate(rand.Reader, leaf, leaf, &key.PublicKey, key)
	return tls.Certificate{Certificate: [][]byte{der}, PrivateKey: key}, err
}

const maxFrame = 20 * 1024 * 1024

func bridge(session *wt.Session, c settings, origin string) {
	var code wt.SessionErrorCode
	defer func() { session.CloseWithError(code, "closed") }()
	ctx, cancel := context.WithTimeout(session.Context(), 5*time.Second)
	defer cancel()
	stream, err := session.AcceptStream(ctx)
	if err != nil {
		return
	}
	dial := websocket.Dialer{NetDialContext: func(ctx context.Context, _, _ string) (net.Conn, error) { return dialPipe(ctx, c.Pipe) }, HandshakeTimeout: 5 * time.Second}
	socket, _, err := dial.DialContext(ctx, "ws://localhost/bridge", http.Header{"Origin": {origin}, "X-Bridge-Secret": {c.Secret}})
	if err != nil {
		return
	}
	defer socket.Close()
	socket.SetReadLimit(maxFrame)
	go func() {
		defer socket.Close()
		scanner := bufio.NewScanner(stream)
		scanner.Buffer(make([]byte, 4096), maxFrame+1)
		for scanner.Scan() {
			if err := socket.WriteMessage(websocket.TextMessage, scanner.Bytes()); err != nil {
				return
			}
		}
	}()
	for {
		_, payload, err := socket.ReadMessage()
		if err != nil {
			var closed *websocket.CloseError
			if errors.As(err, &closed) && closed.Code >= 1000 && closed.Code <= 4999 {
				code = wt.SessionErrorCode(closed.Code)
			}
			return
		}
		stream.SetWriteDeadline(time.Now().Add(30 * time.Second))
		if _, err := stream.Write(append(payload, '\n')); err != nil {
			return
		}
	}
}

func run() error {
	input := bufio.NewReader(os.Stdin)
	line, err := input.ReadBytes('\n')
	if err != nil {
		return err
	}
	var c settings
	if err = json.Unmarshal(line, &c); err != nil {
		return err
	}
	pair, err := certificate(c)
	if err != nil {
		return err
	}
	var udp net.PacketConn
	for i := 0; i < c.PortRange; i++ {
		udp, err = net.ListenPacket("udp4", net.JoinHostPort("127.0.0.1", strconv.Itoa(c.Port+i)))
		if err == nil {
			break
		}
	}
	if udp == nil {
		return errors.New("no available loopback UDP port")
	}
	defer udp.Close()
	mux := http.NewServeMux()
	server := wt.Server{H3: &http3.Server{TLSConfig: &tls.Config{Certificates: []tls.Certificate{pair}, NextProtos: []string{"h3"}, MinVersion: tls.VersionTLS13}, Handler: mux}, CheckOrigin: func(r *http.Request) bool { return slices.Contains(c.Origins, r.Header.Get("Origin")) }}
	mux.HandleFunc("/bridge", func(w http.ResponseWriter, r *http.Request) {
		s, err := server.Upgrade(w, r)
		if err != nil {
			http.Error(w, "WebTransport connection refused", http.StatusForbidden)
			return
		}
		bridge(s, c, r.Header.Get("Origin"))
	})
	hash := sha256.Sum256(pair.Certificate[0])
	if err = json.NewEncoder(os.Stdout).Encode(map[string]any{"port": udp.LocalAddr().(*net.UDPAddr).Port, "pin": hex.EncodeToString(hash[:])}); err != nil {
		return err
	}
	go func() { io.Copy(io.Discard, input); udp.Close() }()
	return server.Serve(udp)
}

func main() {
	if err := run(); err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
}
