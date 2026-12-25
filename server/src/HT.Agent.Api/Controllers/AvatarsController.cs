using HT.Agent.Infrastructure.Services;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;

namespace HT.Agent.Api.Controllers;

/// <summary>头像图片（从钉钉同步来的，服务器存着一份）。网页用 &lt;img&gt; 直接取，带不上登录令牌，所以不要求登录；
/// 地址里的编号带着头像地址的指纹，猜不出来，和钉钉自己的头像地址一样（那个也是不用登录就能打开的）。
/// 一个编号对应的图不会变（头像换了编号也换），所以让浏览器长期存着，不用每次来问。</summary>
[ApiController]
[Route("api/avatars")]
[AllowAnonymous]
public class AvatarsController(AvatarService avatars) : ControllerBase
{
    [HttpGet("{token}")]
    public async Task<IActionResult> Get(string token, CancellationToken ct)
    {
        if (await avatars.GetAsync(token, ct) is not { } img)
        {
            Response.Headers.CacheControl = "no-store";
            return NotFound();
        }
        Response.Headers.CacheControl = "public, max-age=31536000, immutable";
        return File(img.Data, img.ContentType);
    }
}
