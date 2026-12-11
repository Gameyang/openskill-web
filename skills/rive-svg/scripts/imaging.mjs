import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { findHeadlessBrowser } from './install.mjs';

const exec = promisify(execFile);

const CSHARP_IMAGING_SOURCE = String.raw`
using System;
using System.Collections.Generic;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Imaging;
using System.Runtime.InteropServices;

namespace OpenSkill.RiveSvg
{
    public sealed class ImagingV1
    {
        public static Bitmap LoadExifOrientedBitmap(string path)
        {
            using (Image raw = Image.FromFile(path))
            {
                Bitmap copy = new Bitmap(raw.Width, raw.Height, PixelFormat.Format32bppArgb);
                copy.SetResolution(96f, 96f);
                using (Graphics g = Graphics.FromImage(copy))
                {
                    g.CompositingMode = CompositingMode.SourceCopy;
                    g.DrawImage(raw, new Rectangle(0, 0, raw.Width, raw.Height));
                }

                int orientationIdx = Array.IndexOf(raw.PropertyIdList, 0x0112);
                if (orientationIdx >= 0)
                {
                    PropertyItem prop = raw.GetPropertyItem(0x0112);
                    if (prop != null && prop.Value != null && prop.Value.Length >= 2)
                    {
                        ushort orient = BitConverter.ToUInt16(prop.Value, 0);
                        RotateFlipType rf = RotateFlipType.RotateNoneFlipNone;
                        if (orient == 2) rf = RotateFlipType.RotateNoneFlipX;
                        else if (orient == 3) rf = RotateFlipType.Rotate180FlipNone;
                        else if (orient == 4) rf = RotateFlipType.Rotate180FlipX;
                        else if (orient == 5) rf = RotateFlipType.Rotate90FlipX;
                        else if (orient == 6) rf = RotateFlipType.Rotate90FlipNone;
                        else if (orient == 7) rf = RotateFlipType.Rotate270FlipX;
                        else if (orient == 8) rf = RotateFlipType.Rotate270FlipNone;
                        if (rf != RotateFlipType.RotateNoneFlipNone)
                        {
                            copy.RotateFlip(rf);
                        }
                    }
                }
                return copy;
            }
        }

        private static byte[] ExtractBgra(Bitmap bmp)
        {
            int w = bmp.Width;
            int h = bmp.Height;
            byte[] buf = new byte[w * h * 4];
            Rectangle rect = new Rectangle(0, 0, w, h);
            BitmapData bd = bmp.LockBits(rect, ImageLockMode.ReadOnly, PixelFormat.Format32bppArgb);
            try
            {
                int rowBytes = w * 4;
                if (bd.Stride == rowBytes)
                {
                    Marshal.Copy(bd.Scan0, buf, 0, buf.Length);
                }
                else
                {
                    for (int y = 0; y < h; y++)
                    {
                        IntPtr rowPtr = IntPtr.Add(bd.Scan0, y * bd.Stride);
                        Marshal.Copy(rowPtr, buf, y * rowBytes, rowBytes);
                    }
                }
            }
            finally
            {
                bmp.UnlockBits(bd);
            }
            return buf;
        }

        private static void WriteBgra(Bitmap bmp, byte[] buf)
        {
            int w = bmp.Width;
            int h = bmp.Height;
            Rectangle rect = new Rectangle(0, 0, w, h);
            BitmapData bd = bmp.LockBits(rect, ImageLockMode.WriteOnly, PixelFormat.Format32bppArgb);
            try
            {
                int rowBytes = w * 4;
                if (bd.Stride == rowBytes)
                {
                    Marshal.Copy(buf, 0, bd.Scan0, buf.Length);
                }
                else
                {
                    for (int y = 0; y < h; y++)
                    {
                        IntPtr rowPtr = IntPtr.Add(bd.Scan0, y * bd.Stride);
                        Marshal.Copy(buf, y * rowBytes, rowPtr, rowBytes);
                    }
                }
            }
            finally
            {
                bmp.UnlockBits(bd);
            }
        }

        public static string GetSize(string srcPath)
        {
            using (Bitmap bmp = LoadExifOrientedBitmap(srcPath))
            {
                return "{\"width\":" + bmp.Width + ",\"height\":" + bmp.Height + "}";
            }
        }

        public static string Upscale(string srcPath, string dstPath, double scale)
        {
            using (Bitmap src = LoadExifOrientedBitmap(srcPath))
            {
                int dstW = Math.Max(1, (int)Math.Round(src.Width * scale));
                int dstH = Math.Max(1, (int)Math.Round(src.Height * scale));
                using (Bitmap dst = new Bitmap(dstW, dstH, PixelFormat.Format32bppArgb))
                {
                    dst.SetResolution(96f, 96f);
                    using (Graphics g = Graphics.FromImage(dst))
                    {
                        g.InterpolationMode = InterpolationMode.HighQualityBicubic;
                        g.SmoothingMode = SmoothingMode.HighQuality;
                        g.PixelOffsetMode = PixelOffsetMode.HighQuality;
                        g.CompositingQuality = CompositingQuality.HighQuality;
                        g.DrawImage(src, new Rectangle(0, 0, dstW, dstH), new Rectangle(0, 0, src.Width, src.Height), GraphicsUnit.Pixel);
                    }
                    dst.Save(dstPath, ImageFormat.Png);
                }
                return "{\"srcWidth\":" + src.Width + ",\"srcHeight\":" + src.Height + ",\"width\":" + dstW + ",\"height\":" + dstH + ",\"scale\":" + scale.ToString(System.Globalization.CultureInfo.InvariantCulture) + "}";
            }
        }

        public static string CropPart(string srcPath, string dstPath, int bx, int by, int bw, int bh, int pad)
        {
            using (Bitmap src = LoadExifOrientedBitmap(srcPath))
            {
                int x0 = Math.Max(0, bx - pad);
                int y0 = Math.Max(0, by - pad);
                int x1 = Math.Min(src.Width, bx + bw + pad);
                int y1 = Math.Min(src.Height, by + bh + pad);
                int cw = Math.Max(1, x1 - x0);
                int ch = Math.Max(1, y1 - y0);

                using (Bitmap dst = new Bitmap(cw, ch, PixelFormat.Format32bppArgb))
                {
                    dst.SetResolution(96f, 96f);
                    using (Graphics g = Graphics.FromImage(dst))
                    {
                        g.CompositingMode = CompositingMode.SourceCopy;
                        g.DrawImage(src, new Rectangle(0, 0, cw, ch), new Rectangle(x0, y0, cw, ch), GraphicsUnit.Pixel);
                    }
                    dst.Save(dstPath, ImageFormat.Png);
                }

                return "{\"srcWidth\":" + src.Width + ",\"srcHeight\":" + src.Height +
                       ",\"box\":[" + bx + "," + by + "," + bw + "," + bh + "]" +
                       ",\"paddedBox\":[" + x0 + "," + y0 + "," + cw + "," + ch + "]" +
                       ",\"width\":" + cw + ",\"height\":" + ch + "}";
            }
        }

        public static string MatteWhite(string srcPath, string dstPath, int threshold, int feather)
        {
            using (Bitmap bmp = LoadExifOrientedBitmap(srcPath))
            {
                int w = bmp.Width;
                int h = bmp.Height;
                int total = w * h;
                byte[] px = ExtractBgra(bmp);
                bool[] cleared = new bool[total];
                Queue<int> queue = new Queue<int>();

                for (int x = 0; x < w; x++)
                {
                    int topIdx = x;
                    int botIdx = (h - 1) * w + x;
                    TryEnqueueBorder(topIdx, px, threshold, cleared, queue);
                    if (botIdx != topIdx) TryEnqueueBorder(botIdx, px, threshold, cleared, queue);
                }
                for (int y = 1; y < h - 1; y++)
                {
                    int leftIdx = y * w;
                    int rightIdx = y * w + (w - 1);
                    TryEnqueueBorder(leftIdx, px, threshold, cleared, queue);
                    if (rightIdx != leftIdx) TryEnqueueBorder(rightIdx, px, threshold, cleared, queue);
                }

                int clearedCount = 0;
                while (queue.Count > 0)
                {
                    int idx = queue.Dequeue();
                    clearedCount++;
                    px[idx * 4 + 3] = 0;

                    int cx = idx % w;
                    int cy = idx / w;
                    if (cx > 0) TryEnqueueBorder(idx - 1, px, threshold, cleared, queue);
                    if (cx + 1 < w) TryEnqueueBorder(idx + 1, px, threshold, cleared, queue);
                    if (cy > 0) TryEnqueueBorder(idx - w, px, threshold, cleared, queue);
                    if (cy + 1 < h) TryEnqueueBorder(idx + w, px, threshold, cleared, queue);
                }

                int featheredCount = 0;
                if (feather > 0 && clearedCount > 0)
                {
                    int[] dist = new int[total];
                    Queue<int> fQueue = new Queue<int>();
                    for (int i = 0; i < total; i++)
                    {
                        if (cleared[i])
                        {
                            dist[i] = 0;
                            fQueue.Enqueue(i);
                        }
                        else
                        {
                            dist[i] = -1;
                        }
                    }

                    while (fQueue.Count > 0)
                    {
                        int idx = fQueue.Dequeue();
                        int nextD = dist[idx] + 1;
                        if (nextD > feather) continue;

                        int cx = idx % w;
                        int cy = idx / w;
                        int[] neighbors = new int[4] {
                            cx > 0 ? idx - 1 : -1,
                            cx + 1 < w ? idx + 1 : -1,
                            cy > 0 ? idx - w : -1,
                            cy + 1 < h ? idx + w : -1
                        };
                        for (int n = 0; n < 4; n++)
                        {
                            int nb = neighbors[n];
                            if (nb >= 0 && dist[nb] < 0)
                            {
                                dist[nb] = nextD;
                                fQueue.Enqueue(nb);
                                int p = nb * 4;
                                byte b = px[p];
                                byte g = px[p + 1];
                                byte r = px[p + 2];
                                int minC = Math.Min(r, Math.Min(g, b));
                                int softFloor = Math.Max(0, threshold - 28);
                                if (minC >= softFloor)
                                {
                                    double scale = (double)nextD / (feather + 1.0);
                                    px[p + 3] = (byte)Math.Max(0, Math.Min(255, (int)Math.Round(px[p + 3] * scale)));
                                    featheredCount++;
                                }
                            }
                        }
                    }
                }

                WriteBgra(bmp, px);
                bmp.Save(dstPath, ImageFormat.Png);

                double pct = total > 0 ? (clearedCount * 100.0 / total) : 0.0;
                return "{\"width\":" + w + ",\"height\":" + h + ",\"totalPixels\":" + total +
                       ",\"clearedPixels\":" + clearedCount + ",\"featheredPixels\":" + featheredCount +
                       ",\"clearedPct\":" + pct.ToString("F2", System.Globalization.CultureInfo.InvariantCulture) + "}";
            }
        }

        private static void TryEnqueueBorder(int idx, byte[] px, int threshold, bool[] cleared, Queue<int> queue)
        {
            if (cleared[idx]) return;
            int p = idx * 4;
            byte b = px[p];
            byte g = px[p + 1];
            byte r = px[p + 2];
            byte a = px[p + 3];
            if (a < 10 || (r >= threshold && g >= threshold && b >= threshold))
            {
                cleared[idx] = true;
                queue.Enqueue(idx);
            }
        }

        public static string PreprocessSquarePng(string srcPath, string dstPath, int targetSize, string padMode, bool autoCrop, int bgThreshold)
        {
            using (Bitmap src = LoadExifOrientedBitmap(srcPath))
            {
                int w = src.Width;
                int h = src.Height;
                int minX = 0;
                int minY = 0;
                int maxX = w - 1;
                int maxY = h - 1;

                if (autoCrop)
                {
                    byte[] px = ExtractBgra(src);
                    int foundMinX = w;
                    int foundMinY = h;
                    int foundMaxX = -1;
                    int foundMaxY = -1;
                    for (int y = 0; y < h; y++)
                    {
                        int rowOffset = y * w;
                        for (int x = 0; x < w; x++)
                        {
                            int p = (rowOffset + x) * 4;
                            byte b = px[p];
                            byte g = px[p + 1];
                            byte r = px[p + 2];
                            byte a = px[p + 3];
                            if (a >= 10 && (r < bgThreshold || g < bgThreshold || b < bgThreshold))
                            {
                                if (x < foundMinX) foundMinX = x;
                                if (x > foundMaxX) foundMaxX = x;
                                if (y < foundMinY) foundMinY = y;
                                if (y > foundMaxY) foundMaxY = y;
                            }
                        }
                    }
                    if (foundMaxX >= foundMinX && foundMaxY >= foundMinY)
                    {
                        int margin = 8;
                        minX = Math.Max(0, foundMinX - margin);
                        minY = Math.Max(0, foundMinY - margin);
                        maxX = Math.Min(w - 1, foundMaxX + margin);
                        maxY = Math.Min(h - 1, foundMaxY + margin);
                    }
                }

                int cropW = Math.Max(1, maxX - minX + 1);
                int cropH = Math.Max(1, maxY - minY + 1);
                double scale = Math.Min((double)targetSize / cropW, (double)targetSize / cropH);
                int drawW = Math.Max(1, Math.Min(targetSize, (int)Math.Round(cropW * scale)));
                int drawH = Math.Max(1, Math.Min(targetSize, (int)Math.Round(cropH * scale)));
                int offX = (targetSize - drawW) / 2;
                int offY = (targetSize - drawH) / 2;

                Color bg = string.Equals(padMode, "gray", StringComparison.OrdinalIgnoreCase)
                    ? Color.FromArgb(255, 128, 128, 128)
                    : Color.FromArgb(255, 255, 255, 255);

                using (Bitmap dst = new Bitmap(targetSize, targetSize, PixelFormat.Format32bppArgb))
                {
                    dst.SetResolution(96f, 96f);
                    using (Graphics g = Graphics.FromImage(dst))
                    {
                        g.Clear(bg);
                        g.InterpolationMode = InterpolationMode.HighQualityBicubic;
                        g.SmoothingMode = SmoothingMode.HighQuality;
                        g.PixelOffsetMode = PixelOffsetMode.HighQuality;
                        g.CompositingQuality = CompositingQuality.HighQuality;
                        g.DrawImage(src, new Rectangle(offX, offY, drawW, drawH), new Rectangle(minX, minY, cropW, cropH), GraphicsUnit.Pixel);
                    }
                    dst.Save(dstPath, ImageFormat.Png);
                }

                return "{\"srcWidth\":" + w + ",\"srcHeight\":" + h +
                       ",\"cropBox\":[" + minX + "," + minY + "," + cropW + "," + cropH + "]" +
                       ",\"drawBox\":[" + offX + "," + offY + "," + drawW + "," + drawH + "]" +
                       ",\"outputSize\":" + targetSize + "}";
            }
        }

        private static double[] CompositeWhiteRgb(Bitmap bmp)
        {
            int w = bmp.Width;
            int h = bmp.Height;
            int n = w * h;
            byte[] px = ExtractBgra(bmp);
            double[] rgb = new double[n * 3];
            for (int i = 0; i < n; i++)
            {
                int p = i * 4;
                double a = px[p + 3] / 255.0;
                double invA = 1.0 - a;
                int dst = i * 3;
                rgb[dst] = px[p + 2] * a + 255.0 * invA;
                rgb[dst + 1] = px[p + 1] * a + 255.0 * invA;
                rgb[dst + 2] = px[p] * a + 255.0 * invA;
            }
            return rgb;
        }

        private static double[] BuildGaussianKernel(double sigma, int radius)
        {
            int len = radius * 2 + 1;
            double[] k = new double[len];
            double denom = 2.0 * sigma * sigma;
            double sum = 0.0;
            for (int i = -radius; i <= radius; i++)
            {
                double val = Math.Exp(-(i * i) / denom);
                k[i + radius] = val;
                sum += val;
            }
            for (int i = 0; i < len; i++) k[i] /= sum;
            return k;
        }

        private static int ReflectIndex(int idx, int len)
        {
            if (len <= 1) return 0;
            while (idx < 0 || idx >= len)
            {
                if (idx < 0) idx = -idx - 1;
                if (idx >= len) idx = 2 * len - idx - 1;
            }
            return idx;
        }

        private static double[] GaussianFilter2D(double[] input, int w, int h, double[] kernel, int radius)
        {
            int n = w * h;
            double[] temp = new double[n];
            double[] output = new double[n];

            for (int y = 0; y < h; y++)
            {
                int row = y * w;
                for (int x = 0; x < w; x++)
                {
                    double acc = 0.0;
                    for (int k = -radius; k <= radius; k++)
                    {
                        int rx = ReflectIndex(x + k, w);
                        acc += input[row + rx] * kernel[k + radius];
                    }
                    temp[row + x] = acc;
                }
            }

            for (int y = 0; y < h; y++)
            {
                int row = y * w;
                for (int x = 0; x < w; x++)
                {
                    double acc = 0.0;
                    for (int k = -radius; k <= radius; k++)
                    {
                        int ry = ReflectIndex(y + k, h);
                        acc += temp[ry * w + x] * kernel[k + radius];
                    }
                    output[row + x] = acc;
                }
            }

            return output;
        }

        public static string ScoreFidelity(string refPath, string candPath, int fgThreshold)
        {
            using (Bitmap refBmp = LoadExifOrientedBitmap(refPath))
            using (Bitmap candRaw = LoadExifOrientedBitmap(candPath))
            {
                int w = refBmp.Width;
                int h = refBmp.Height;
                int candOrigW = candRaw.Width;
                int candOrigH = candRaw.Height;
                Bitmap candResized = null;
                try
                {
                    Bitmap candBmp = candRaw;
                    if (candOrigW != w || candOrigH != h)
                    {
                        candResized = new Bitmap(w, h, PixelFormat.Format32bppArgb);
                        candResized.SetResolution(96f, 96f);
                        using (Graphics g = Graphics.FromImage(candResized))
                        {
                            g.InterpolationMode = InterpolationMode.HighQualityBicubic;
                            g.SmoothingMode = SmoothingMode.HighQuality;
                            g.PixelOffsetMode = PixelOffsetMode.HighQuality;
                            g.CompositingQuality = CompositingQuality.HighQuality;
                            g.DrawImage(candRaw, new Rectangle(0, 0, w, h), new Rectangle(0, 0, candOrigW, candOrigH), GraphicsUnit.Pixel);
                        }
                        candBmp = candResized;
                    }

                    double[] refRgb = CompositeWhiteRgb(refBmp);
                    double[] candRgb = CompositeWhiteRgb(candBmp);
                    int n = w * h;

                    double c1 = (0.01 * 255.0) * (0.01 * 255.0);
                    double c2 = (0.03 * 255.0) * (0.03 * 255.0);
                    double[] kernel = BuildGaussianKernel(1.5, 6);

                    double[] ssimSum = new double[n];
                    double[] chX = new double[n];
                    double[] chY = new double[n];
                    double[] chXX = new double[n];
                    double[] chYY = new double[n];
                    double[] chXY = new double[n];

                    for (int ch = 0; ch < 3; ch++)
                    {
                        for (int i = 0; i < n; i++)
                        {
                            double xv = refRgb[i * 3 + ch];
                            double yv = candRgb[i * 3 + ch];
                            chX[i] = xv;
                            chY[i] = yv;
                            chXX[i] = xv * xv;
                            chYY[i] = yv * yv;
                            chXY[i] = xv * yv;
                        }

                        double[] muX = GaussianFilter2D(chX, w, h, kernel, 6);
                        double[] muY = GaussianFilter2D(chY, w, h, kernel, 6);
                        double[] fXX = GaussianFilter2D(chXX, w, h, kernel, 6);
                        double[] fYY = GaussianFilter2D(chYY, w, h, kernel, 6);
                        double[] fXY = GaussianFilter2D(chXY, w, h, kernel, 6);

                        for (int i = 0; i < n; i++)
                        {
                            double ux = muX[i];
                            double uy = muY[i];
                            double ux2 = ux * ux;
                            double uy2 = uy * uy;
                            double uxy = ux * uy;
                            double sx2 = Math.Max(0.0, fXX[i] - ux2);
                            double sy2 = Math.Max(0.0, fYY[i] - uy2);
                            double sxy = fXY[i] - uxy;
                            double num = (2.0 * uxy + c1) * (2.0 * sxy + c2);
                            double den = (ux2 + uy2 + c1) * (sx2 + sy2 + c2);
                            ssimSum[i] += (num / den);
                        }
                    }

                    bool[] fgMask = new bool[n];
                    double globalSum = 0.0;
                    double fgSum = 0.0;
                    int fgCount = 0;
                    int minX = w;
                    int minY = h;
                    int maxX = -1;
                    int maxY = -1;

                    for (int y = 0; y < h; y++)
                    {
                        int row = y * w;
                        for (int x = 0; x < w; x++)
                        {
                            int idx = row + x;
                            double sVal = ssimSum[idx] / 3.0;
                            globalSum += sVal;

                            int p = idx * 3;
                            if (refRgb[p] < fgThreshold || refRgb[p + 1] < fgThreshold || refRgb[p + 2] < fgThreshold)
                            {
                                fgMask[idx] = true;
                                fgSum += sVal;
                                fgCount++;
                                if (x < minX) minX = x;
                                if (x > maxX) maxX = x;
                                if (y < minY) minY = y;
                                if (y > maxY) maxY = y;
                            }
                        }
                    }

                    double globalSsim = globalSum / n;
                    double fgSsim = fgCount > 0 ? (fgSum / fgCount) : globalSsim;
                    double fgCoverage = fgCount > 0 ? ((double)fgCount / n) : 1.0;

                    double bboxSsim = globalSsim;
                    if (fgCount > 0)
                    {
                        double bSum = 0.0;
                        int bCount = 0;
                        for (int y = minY; y <= maxY; y++)
                        {
                            int row = y * w;
                            for (int x = minX; x <= maxX; x++)
                            {
                                bSum += ssimSum[row + x] / 3.0;
                                bCount++;
                            }
                        }
                        if (bCount > 0) bboxSsim = bSum / bCount;
                    }

                    double sqErr = 0.0;
                    double absErr = 0.0;
                    int totalCh = n * 3;
                    for (int i = 0; i < totalCh; i++)
                    {
                        double d = refRgb[i] - candRgb[i];
                        sqErr += d * d;
                        absErr += Math.Abs(d);
                    }
                    double mse = sqErr / totalCh;
                    double mae = absErr / totalCh;
                    double psnr = mse <= 1e-12 ? 99.99 : 10.0 * Math.Log10((255.0 * 255.0) / mse);

                    return "{" +
                        "\"refSize\":[" + w + "," + h + "]," +
                        "\"candOrigSize\":[" + candOrigW + "," + candOrigH + "]," +
                        "\"fgCoveragePct\":" + (fgCoverage * 100.0).ToString("F2", System.Globalization.CultureInfo.InvariantCulture) + "," +
                        "\"globalSsim\":" + globalSsim.ToString("F4", System.Globalization.CultureInfo.InvariantCulture) + "," +
                        "\"globalSsimPct\":" + (globalSsim * 100.0).ToString("F2", System.Globalization.CultureInfo.InvariantCulture) + "," +
                        "\"foregroundSsim\":" + fgSsim.ToString("F4", System.Globalization.CultureInfo.InvariantCulture) + "," +
                        "\"foregroundSsimPct\":" + (fgSsim * 100.0).ToString("F2", System.Globalization.CultureInfo.InvariantCulture) + "," +
                        "\"bboxSsim\":" + bboxSsim.ToString("F4", System.Globalization.CultureInfo.InvariantCulture) + "," +
                        "\"bboxSsimPct\":" + (bboxSsim * 100.0).ToString("F2", System.Globalization.CultureInfo.InvariantCulture) + "," +
                        "\"psnrDb\":" + psnr.ToString("F2", System.Globalization.CultureInfo.InvariantCulture) + "," +
                        "\"rgbMae\":" + mae.ToString("F2", System.Globalization.CultureInfo.InvariantCulture) +
                        "}";
                }
                finally
                {
                    if (candResized != null) candResized.Dispose();
                }
            }
        }
    }
}
`;

function psSingleQuote(value) {
  return `'${String(value).replaceAll("'", "''")}'`;
}

async function runCSharpImaging(invokeExpression, timeoutMs = 60_000) {
  if (process.platform !== 'win32') {
    throw new Error('Built-in imaging module relies on Windows .NET System.Drawing (win32).');
  }
  const dir = await mkdtemp(join(tmpdir(), 'openskill-img-'));
  const ps1Path = join(dir, 'run.ps1');
  const script = [
    "$ErrorActionPreference = 'Stop'",
    "$src = @'",
    CSHARP_IMAGING_SOURCE,
    "'@",
    "if (-not ('OpenSkill.RiveSvg.ImagingV1' -as [type])) {",
    "  Add-Type -ReferencedAssemblies 'System.Drawing' -TypeDefinition $src",
    "}",
    invokeExpression,
  ].join('\r\n');

  try {
    await writeFile(ps1Path, script, 'utf8');
    const { stdout } = await exec(
      'powershell.exe',
      ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', ps1Path],
      { timeout: timeoutMs, windowsHide: true, maxBuffer: 4 * 1024 * 1024 },
    );
    const trimmed = stdout.trim().replace(/^\uFEFF/, '');
    return trimmed ? JSON.parse(trimmed) : {};
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}

export async function getImageSize(imagePath) {
  const abs = resolve(imagePath);
  return runCSharpImaging(
    `Write-Output ([OpenSkill.RiveSvg.ImagingV1]::GetSize(${psSingleQuote(abs)}))`,
  );
}

export async function upscaleImage({ input, output, scale = 2 }) {
  const src = resolve(input);
  const dst = resolve(output);
  if (!Number.isFinite(scale) || scale <= 0) {
    throw new Error(`Invalid scale factor: ${scale}`);
  }
  await mkdir(dirname(dst), { recursive: true });
  const res = await runCSharpImaging(
    `Write-Output ([OpenSkill.RiveSvg.ImagingV1]::Upscale(${psSingleQuote(src)}, ${psSingleQuote(dst)}, ${Number(scale)}))`,
    120_000,
  );
  return { input: src, output: dst, ...res };
}

export async function cropPart({ input, output, box, pad = 24 }) {
  if (!Array.isArray(box) || box.length !== 4 || box.some(v => !Number.isFinite(v))) {
    throw new Error('box must be four finite numbers: [x, y, w, h]');
  }
  const [x, y, w, h] = box.map(v => Math.round(v));
  const safePad = Math.max(0, Math.round(pad));
  const src = resolve(input);
  const dst = resolve(output);
  await mkdir(dirname(dst), { recursive: true });
  const res = await runCSharpImaging(
    `Write-Output ([OpenSkill.RiveSvg.ImagingV1]::CropPart(${psSingleQuote(src)}, ${psSingleQuote(dst)}, ${x}, ${y}, ${w}, ${h}, ${safePad}))`,
  );
  return { input: src, output: dst, ...res };
}

export async function matteWhite({ input, output, threshold = 246, feather = 2 }) {
  const src = resolve(input);
  const dst = resolve(output);
  const th = Math.max(0, Math.min(255, Math.round(threshold)));
  const ft = Math.max(0, Math.min(8, Math.round(feather)));
  await mkdir(dirname(dst), { recursive: true });
  const res = await runCSharpImaging(
    `Write-Output ([OpenSkill.RiveSvg.ImagingV1]::MatteWhite(${psSingleQuote(src)}, ${psSingleQuote(dst)}, ${th}, ${ft}))`,
    120_000,
  );
  return { input: src, output: dst, threshold: th, feather: ft, ...res };
}

export async function preprocessSquarePng({ input, output, size = 448, pad = 'white', autoCrop = false, bgThreshold = 250 }) {
  const src = resolve(input);
  const dst = resolve(output);
  const sz = Math.max(64, Math.round(size));
  const padMode = pad === 'gray' ? 'gray' : 'white';
  const cropFlag = autoCrop ? '$true' : '$false';
  await mkdir(dirname(dst), { recursive: true });
  const res = await runCSharpImaging(
    `Write-Output ([OpenSkill.RiveSvg.ImagingV1]::PreprocessSquarePng(${psSingleQuote(src)}, ${psSingleQuote(dst)}, ${sz}, ${psSingleQuote(padMode)}, ${cropFlag}, ${Math.round(bgThreshold)}))`,
  );
  return { input: src, output: dst, pad: padMode, autoCrop: Boolean(autoCrop), ...res };
}

export function inferSvgDimensions(svgContent, targetLongSide = 1024) {
  const svgTag = /<svg\b([^>]*)>/i.exec(svgContent);
  if (!svgTag) return { width: targetLongSide, height: targetLongSide };
  const attrs = svgTag[1];

  let rawW = null;
  let rawH = null;
  const vbMatch = /\bviewBox\s*=\s*(?:"([^"]*)"|'([^']*)')/i.exec(attrs);
  if (vbMatch) {
    const parts = (vbMatch[1] ?? vbMatch[2] ?? '').trim().split(/[\s,]+/).map(Number);
    if (parts.length === 4 && parts.every(Number.isFinite) && parts[2] > 0 && parts[3] > 0) {
      rawW = parts[2];
      rawH = parts[3];
    }
  }
  if (!rawW || !rawH) {
    const wMatch = /\bwidth\s*=\s*(?:"([0-9.]+)(?:px)?"|'([0-9.]+)(?:px)?')/i.exec(attrs);
    const hMatch = /\bheight\s*=\s*(?:"([0-9.]+)(?:px)?"|'([0-9.]+)(?:px)?')/i.exec(attrs);
    if (wMatch && hMatch) {
      const w = Number(wMatch[1] ?? wMatch[2]);
      const h = Number(hMatch[1] ?? hMatch[2]);
      if (Number.isFinite(w) && Number.isFinite(h) && w > 0 && h > 0) {
        rawW = w;
        rawH = h;
      }
    }
  }
  if (!rawW || !rawH) return { width: targetLongSide, height: targetLongSide };

  const scale = targetLongSide / Math.max(rawW, rawH);
  return {
    width: Math.max(1, Math.round(rawW * scale)),
    height: Math.max(1, Math.round(rawH * scale)),
  };
}

export async function renderSvgPreview({ input, output, size = 1024, width = null, height = null }) {
  const inputPath = resolve(input);
  const outputPath = resolve(output);
  const svgContent = await readFile(inputPath, 'utf8');
  const inferred = inferSvgDimensions(svgContent, size);
  const outWidth = Number.isFinite(width) && width > 0 ? Math.round(width) : inferred.width;
  const outHeight = Number.isFinite(height) && height > 0 ? Math.round(height) : inferred.height;

  const browserInfo = await findHeadlessBrowser();
  if (!browserInfo) {
    throw new Error('Could not find msedge.exe or chrome.exe (set OPENSKILL_RIVE_SVG_BROWSER if installed elsewhere).');
  }

  await mkdir(dirname(outputPath), { recursive: true });
  const tempDir = await mkdtemp(join(tmpdir(), 'openskill-svg-preview-'));
  const htmlPath = join(tempDir, 'preview.html');

  const html = `<!doctype html>
<html>
<head>
<meta charset="utf-8">
<style>
  html, body {
    margin: 0;
    padding: 0;
    width: ${outWidth}px;
    height: ${outHeight}px;
    background: #ffffff;
    overflow: hidden;
  }
  svg {
    width: ${outWidth}px;
    height: ${outHeight}px;
    display: block;
  }
</style>
</head>
<body>
${svgContent}
</body>
</html>`;

  try {
    await writeFile(htmlPath, html, 'utf8');
    await exec(
      browserInfo.path,
      [
        '--headless',
        '--disable-gpu',
        '--hide-scrollbars',
        '--no-first-run',
        `--window-size=${outWidth},${outHeight}`,
        `--screenshot=${outputPath}`,
        pathToFileURL(htmlPath).href,
      ],
      { timeout: 30_000, windowsHide: true },
    );

    const outStat = await stat(outputPath);
    if (!outStat.isFile() || outStat.size === 0) {
      throw new Error(`Preview PNG was not generated at ${outputPath}`);
    }

    return {
      input: inputPath,
      output: outputPath,
      browser: browserInfo.path,
      width: outWidth,
      height: outHeight,
      bytes: outStat.size,
    };
  } finally {
    await rm(tempDir, { recursive: true, force: true }).catch(() => {});
  }
}

export async function scoreFidelity(refPath, candPath, fgThreshold = 245) {
  const absRef = resolve(refPath);
  const absCand = resolve(candPath);
  return runCSharpImaging(
    `Write-Output ([OpenSkill.RiveSvg.ImagingV1]::ScoreFidelity(${psSingleQuote(absRef)}, ${psSingleQuote(absCand)}, ${Math.round(fgThreshold)}))`,
    120_000,
  );
}
