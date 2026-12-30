package com.dreamview.media;

/** Quadros de Motion JPEG: cada um é um JPEG, mas muitas câmeras deixam de fora as tabelas de Huffman padrão. */
final class Mjpeg {

    private static final String STANDARD_TABLES =
        "ffc4001f0000010501010101010100000000000000000102030405060708090a0bffc400b510000201030302040305050404" +
        "0000017d01020300041105122131410613516107227114328191a1082342b1c11552d1f02433627282090a161718191a2526" +
        "2728292a3435363738393a434445464748494a535455565758595a636465666768696a737475767778797a83848586878889" +
        "8a92939495969798999aa2a3a4a5a6a7a8a9aab2b3b4b5b6b7b8b9bac2c3c4c5c6c7c8c9cad2d3d4d5d6d7d8d9dae1e2e3e4" +
        "e5e6e7e8e9eaf1f2f3f4f5f6f7f8f9faffc4001f0100030101010101010101010000000000000102030405060708090a0bff" +
        "c400b51100020102040403040705040400010277000102031104052131061241510761711322328108144291a1b1c1092333" +
        "52f0156272d10a162434e125f11718191a262728292a35363738393a434445464748494a535455565758595a636465666768" +
        "696a737475767778797a82838485868788898a92939495969798999aa2a3a4a5a6a7a8a9aab2b3b4b5b6b7b8b9bac2c3c4c5" +
        "c6c7c8c9cad2d3d4d5d6d7d8d9dae2e3e4e5e6e7e8e9eaf2f3f4f5f6f7f8f9fa";

    private static final byte[] TABLES = new byte[STANDARD_TABLES.length() / 2];

    static {
        for (int i = 0; i < TABLES.length; i++) TABLES[i] = (byte) Integer.parseInt(STANDARD_TABLES.substring(i * 2, i * 2 + 2), 16);
    }

    private Mjpeg() {}

    /** Devolve o próprio vetor quando o quadro já está completo. */
    static byte[] complete(byte[] jpeg, int size) {
        int at = 2;
        while (at + 4 <= size && (jpeg[at] & 0xFF) == 0xFF) {
            int marker = jpeg[at + 1] & 0xFF;
            if (marker == 0xC4) return jpeg;
            if (marker == 0xDA) return withTables(jpeg, size, at);
            at += marker == 0xFF ? 1 : 2 + ((jpeg[at + 2] & 0xFF) << 8 | jpeg[at + 3] & 0xFF);
        }
        return jpeg;
    }

    private static byte[] withTables(byte[] jpeg, int size, int at) {
        byte[] out = new byte[size + TABLES.length];
        System.arraycopy(jpeg, 0, out, 0, at);
        System.arraycopy(TABLES, 0, out, at, TABLES.length);
        System.arraycopy(jpeg, at, out, at + TABLES.length, size - at);
        return out;
    }
}
