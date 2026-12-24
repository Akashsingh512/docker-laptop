// Mini Gadget Helper: save the icon of a Start-menu app (shell:AppsFolder\<AppID>) as a PNG.
// Loaded by psworker.ps1 with Add-Type. Uses the same icon Windows shows in Start.
using System;
using System.Drawing;
using System.Drawing.Imaging;
using System.Runtime.InteropServices;

public static class MGAppIcon
{
    [ComImport, Guid("bcc18b79-ba16-442f-80c4-8a59c30c463b"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IShellItemImageFactory { [PreserveSig] int GetImage(SIZE size, int flags, out IntPtr phbm); }

    [StructLayout(LayoutKind.Sequential)]
    struct SIZE { public int cx; public int cy; }

    [DllImport("shell32.dll", CharSet = CharSet.Unicode, PreserveSig = false)]
    static extern void SHCreateItemFromParsingName(string path, IntPtr pbc, [MarshalAs(UnmanagedType.LPStruct)] Guid riid,
        [MarshalAs(UnmanagedType.Interface)] out IShellItemImageFactory ppv);

    [DllImport("gdi32.dll")] static extern bool DeleteObject(IntPtr h);

    public static bool Save(string appId, string outPath, int px)
    {
        IShellItemImageFactory f;
        try { SHCreateItemFromParsingName("shell:AppsFolder\\" + appId, IntPtr.Zero, typeof(IShellItemImageFactory).GUID, out f); }
        catch { return false; }
        IntPtr hb;
        SIZE s; s.cx = px; s.cy = px;
        // SIIGBF_BIGGERSIZEOK | SIIGBF_ICONONLY
        if (f.GetImage(s, 0x1 | 0x4, out hb) != 0 || hb == IntPtr.Zero) return false;
        try
        {
            using (Bitmap src = Image.FromHbitmap(hb))
            {
                Rectangle r = new Rectangle(0, 0, src.Width, src.Height);
                BitmapData d = src.LockBits(r, ImageLockMode.ReadOnly, src.PixelFormat);
                try
                {
                    // FromHbitmap drops the alpha channel; the bytes still have it, so read them as ARGB
                    using (Bitmap wrap = new Bitmap(d.Width, d.Height, d.Stride, PixelFormat.Format32bppPArgb, d.Scan0))
                    using (Bitmap outBmp = new Bitmap(px, px, PixelFormat.Format32bppArgb))
                    using (Graphics g = Graphics.FromImage(outBmp))
                    {
                        g.InterpolationMode = System.Drawing.Drawing2D.InterpolationMode.HighQualityBicubic;
                        g.DrawImage(wrap, 0, 0, px, px);
                        outBmp.Save(outPath, ImageFormat.Png);
                    }
                }
                finally { src.UnlockBits(d); }
            }
            return true;
        }
        catch { return false; }
        finally { DeleteObject(hb); }
    }
}
