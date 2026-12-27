# Brings the loopback interface up inside a fresh network namespace (no iproute2 needed).
import fcntl, socket, struct
s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
fcntl.ioctl(s, 0x8914, struct.pack("16sH", b"lo", 0x1 | 0x8))  # SIOCSIFFLAGS: IFF_UP | IFF_LOOPBACK
